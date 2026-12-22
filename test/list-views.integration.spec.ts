import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { PROJECT_TYPE_ID, TASK_TYPE_ID, seedTypes } from './helpers/types';
import { Task } from '../src/domain/task/task';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import * as amqp from 'amqplib';
import type { Collection, Connection } from 'mongoose';
import {
  UnitOfWork,
  getDatabaseConnectionToken,
} from '@lib-infrastructure/database';
import {
  INBOX_COLLECTION,
  OUTBOX_COLLECTION,
  type EventEnvelope,
} from '@lib-infrastructure/events';
import {
  EVENT_HEADER,
  EVENT_VERSION_HEADER,
  startRabbitMQ,
} from '@lib-infrastructure/rabbitmq';
import { allowNonSeniorManagerChecker } from '../src/application/ports/authorization.ports';
import { AppModule } from '../src/app.module';
import {
  AddProjectMemberCommand,
  RemoveProjectMemberCommand,
} from '../src/application/commands/member.commands';
import {
  ArchiveProjectCommand,
  CreateProjectCommand,
  DeleteProjectCommand,
  RestoreProjectCommand,
  SetProjectManagerCommand,
  UpdateProjectCommand,
} from '../src/application/commands/project.commands';
import {
  AssignTaskCommand,
  ChangeTaskStatusCommand,
  CreateTaskCommand,
  DeleteTaskCommand,
  UpdateTaskCommand,
} from '../src/application/commands/task.commands';
import { ListProjectsQuery } from '../src/application/queries/project.queries';
import {
  ListMyTasksQuery,
  ListTasksQuery,
} from '../src/application/queries/task.queries';
import { LIST_VIEW_PROJECTOR } from '../src/bootstrap/tokens';
import { PROJECT_REPOSITORY, TASK_REPOSITORY } from '../src/bootstrap/tokens';
import type {
  ProjectRepository,
  TaskRepository,
} from '../src/application/ports/resource.ports';
import { NestUpdateTaskHandler } from '../src/presentation/cqrs/resource.handlers';
import type { ListViewProjector } from '../src/application/ports/list-views.ports';
import {
  PROJECT_LIST_VIEW_COLLECTION,
  TASK_LIST_VIEW_COLLECTION,
} from '../src/infrastructure/persistence/mongoose/list-views/list-view.schemas';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function until<T>(
  fn: () =>
    Promise<T | false | null | undefined> | T | false | null | undefined,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await delay(40);
  }
  throw new Error('Timed out waiting for condition');
}

function startFakeRegistry(): Promise<{ server: HttpServer; port: number }> {
  return freePort().then(
    (port) =>
      new Promise((resolve) => {
        const server = createHttpServer((req, res) => {
          if (req.method === 'PUT' && req.url?.startsWith('/v1/instances/')) {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ heartbeatIntervalMs: 30_000 }));
            return;
          }
          if (
            req.method === 'DELETE' &&
            req.url?.startsWith('/v1/instances/')
          ) {
            res.writeHead(204);
            res.end();
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ instances: [] }));
        });
        server.listen(port, '127.0.0.1', () => resolve({ server, port }));
      }),
  );
}

describe('RV2 list views integration (real Mongo rs0 + RabbitMQ)', () => {
  const savedEnv = { ...process.env };
  const suffix = randomUUID().slice(0, 8);
  const exchange = `pm.events.rv2.${suffix}`;
  const queue = `w-resource-management.rv2.${suffix}`;
  const dlx = `${queue}.dlx`;
  const dlq = `${queue}.dlq`;

  let registryServer: HttpServer | undefined;
  let app: INestApplication | undefined;
  let amqpConn: amqp.ChannelModel | undefined;
  let amqpChannel: amqp.Channel | undefined;
  let connection: Connection;
  let uow: UnitOfWork;
  let commandBus: CommandBus;
  let queryBus: QueryBus;
  let projector: ListViewProjector;
  let projectViews: Collection<Record<string, any>>;
  let taskViews: Collection<Record<string, any>>;
  let inbox: Collection;

  async function publishEvent(
    routingKey: string,
    envelope: EventEnvelope<Record<string, unknown>>,
  ): Promise<void> {
    if (envelope.type === 'approval_request') {
      envelope = {
        ...envelope,
        version: 2,
        data: {
          ...envelope.data,
          decidedAt: envelope.occurredAt,
          requesterId: 'requester',
          policy: String((envelope.data.subject as { type: string }).type),
          scope: { type: 'project', id: 'project', label: 'Project' },
        },
      };
    }
    const body = Buffer.from(
      JSON.stringify({ pattern: routingKey, data: envelope }),
      'utf8',
    );
    amqpChannel!.publish(exchange, routingKey, body, {
      persistent: true,
      contentType: 'application/json',
      headers: {
        [EVENT_HEADER]: 1,
        [EVENT_VERSION_HEADER]: envelope.version,
      },
    });
  }

  async function queueCount(name: string): Promise<number> {
    const info = await amqpChannel!.checkQueue(name);
    return info.messageCount;
  }

  beforeAll(async () => {
    const mongoUri = new URL(requireTestEnv('W1_MONGO_URI'));
    mongoUri.pathname = `/rv2_list_views_${suffix}`;
    const rabbitUri = process.env.RESOURCE_INTEGRATION_RABBITMQ_URI!;
    const registry = await startFakeRegistry();
    registryServer = registry.server;

    Object.assign(process.env, {
      SERVICE_NAME: 'w-resource-management',
      PORT: String(await freePort()),
      HEALTH_PORT: String(await freePort()),
      HEALTH_HOST: '127.0.0.1',
      RESOURCE_HOST: '127.0.0.1',
      SERVICE_ADVERTISE_HOST: '127.0.0.1',
      REGISTRY_URL: `http://127.0.0.1:${registry.port}`,
      MONGODB_URI: mongoUri.toString(),
      RABBITMQ_URI: rabbitUri,
      RABBITMQ_QUEUE: queue,
      RABBITMQ_EXCHANGE: exchange,
      RABBITMQ_DLX: dlx,
      RABBITMQ_DLQ: dlq,
      RABBITMQ_RETRY_DELAYS_MS: 'none',
      USERS_COLLECTION: 'users',
      USERS_ID_FIELD: 'keycloakUserId',
    });

    amqpConn = await amqp.connect(rabbitUri);
    amqpChannel = await amqpConn.createChannel();
    await amqpChannel.assertExchange(exchange, 'topic', { durable: true });

    app = await NestFactory.create(
      AppModule.forRoot({
        relay: { intervalMs: 60_000 },
        authorizationChecker: allowNonSeniorManagerChecker,
      }),
      { logger: false, abortOnError: false },
    );
    await app.init();
    await startRabbitMQ(app);
    await app.startAllMicroservices();

    connection = app.get(getDatabaseConnectionToken());

    await seedTypes(connection);
    uow = app.get(UnitOfWork);
    commandBus = app.get(CommandBus);
    queryBus = app.get(QueryBus);
    projector = app.get(LIST_VIEW_PROJECTOR);
    projectViews = connection.db!.collection(PROJECT_LIST_VIEW_COLLECTION);
    taskViews = connection.db!.collection(TASK_LIST_VIEW_COLLECTION);
    inbox = connection.db!.collection(INBOX_COLLECTION);
  }, 60_000);

  afterAll(async () => {
    try {
      await connection?.dropDatabase().catch(() => undefined);
      await app?.close();
    } finally {
      try {
        if (amqpChannel) {
          await amqpChannel.deleteQueue(queue).catch(() => undefined);
          await amqpChannel.deleteQueue(dlq).catch(() => undefined);
          await amqpChannel.deleteExchange(dlx).catch(() => undefined);
          await amqpChannel.deleteExchange(exchange).catch(() => undefined);
          await amqpChannel.close().catch(() => undefined);
        }
        await amqpConn?.close().catch(() => undefined);
      } finally {
        if (registryServer) {
          await new Promise<void>((resolve) =>
            registryServer!.close(() => resolve()),
          );
        }
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
      }
    }
  }, 30_000);

  beforeEach(async () => {
    for (const name of [
      'projects',
      'tasks',
      'task_counters',
      'users',
      PROJECT_LIST_VIEW_COLLECTION,
      TASK_LIST_VIEW_COLLECTION,
      OUTBOX_COLLECTION,
      INBOX_COLLECTION,
    ]) {
      await connection.db!.collection(name).deleteMany({});
    }
  });

  it('synchronously projects every resource write, cascades project renames in-tx, enforces visibility, and serves keyset-paginated list RPCs', async () => {
    const adminId = randomUUID();
    const pm1Id = randomUUID();
    const pm2Id = randomUUID();
    const mem1Id = randomUUID();
    const missingUserId = randomUUID();
    const outsiderId = randomUUID();
    const readerId = randomUUID();

    await connection.db!.collection('users').insertMany([
      {
        keycloakUserId: pm1Id,
        displayName: 'PM One',
        username: 'pm1',
      },
      {
        keycloakUserId: pm2Id,
        displayName: '   ',
        username: 'pm2_handle',
      },
      {
        keycloakUserId: mem1Id,
        displayName: 'Member One',
        username: 'mem1',
      },
    ]);

    const admin = {
      userId: adminId,
      permissions: new Set(['projects:manage-all']),
    };
    const pm1 = { userId: pm1Id, permissions: new Set<string>() };
    const mem1 = { userId: mem1Id, permissions: new Set<string>() };
    const outsider = { userId: outsiderId, permissions: new Set<string>() };
    const reader = {
      userId: readerId,
      permissions: new Set(['projects:read-all']),
    };

    const p1 = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'RVTWO',
        name: 'Alpha Project',
        managerId: pm1Id,
      }),
    );
    const p2 = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'OTHER',
        name: 'Beta Project',
        managerId: missingUserId,
      }),
    );

    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      _id: p1.id,
      name: 'Alpha Project',
      key: 'RVTWO',
      status: 'active',
      managerId: pm1Id,
      managerName: 'PM One',
      memberCount: 1,
      participantIds: [pm1Id],
      taskCounts: { todo: 0, in_progress: 0, in_review: 0, done: 0 },
      sourceVersion: 1,
    });
    expect(await projectViews.findOne({ _id: p2.id })).toMatchObject({
      managerId: missingUserId,
      managerName: null,
    });

    await commandBus.execute(new AddProjectMemberCommand(pm1, p1.id, mem1Id));
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      memberCount: 2,
      participantIds: [pm1Id, mem1Id],
      sourceVersion: 2,
    });

    const t1 = await commandBus.execute(
      new CreateTaskCommand(pm1, p1.id, {
        typeId: TASK_TYPE_ID,
        title: 'Task One',
        priority: 'high',
        dueDate: '2026-12-20',
        assigneeId: mem1Id,
      }),
    );
    const t2 = await commandBus.execute(
      new CreateTaskCommand(pm1, p1.id, {
        typeId: TASK_TYPE_ID,
        title: 'Task Two',
        priority: 'low',
      }),
    );
    expect(await taskViews.findOne({ _id: t1.id })).toMatchObject({
      _id: t1.id,
      projectId: p1.id,
      projectKey: 'RVTWO',
      projectName: 'Alpha Project',
      key: 'RVTWO-1',
      number: 1,
      title: 'Task One',
      status: 'todo',
      priority: 'high',
      dueDate: '2026-12-20',
      assigneeId: mem1Id,
      assigneeName: 'Member One',
      participantIds: [pm1Id, mem1Id],
      approval: null,
      sourceVersion: 1,
    });
    expect(await taskViews.findOne({ _id: t2.id })).toMatchObject({
      dueDate: null,
      assigneeId: null,
      assigneeName: null,
    });
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      taskCounts: { todo: 2, in_progress: 0, in_review: 0, done: 0 },
    });

    await commandBus.execute(
      new UpdateTaskCommand(mem1, t1.id, {
        title: 'Task One Edited',
        priority: 'urgent',
      }),
    );
    await commandBus.execute(new AssignTaskCommand(pm1, t2.id, mem1Id));
    const moved = await commandBus.execute(
      new ChangeTaskStatusCommand(mem1, t1.id, 'in_progress'),
    );
    for (const query of [
      new ListTasksQuery(mem1, p1.id, { status: 'in_progress' }),
      new ListMyTasksQuery(mem1, { status: 'in_progress' }),
    ]) {
      expect((await queryBus.execute(query)).items).toMatchObject([
        { id: t1.id, version: moved.version, canChangeStatus: true },
      ]);
    }
    await commandBus.execute(
      new ChangeTaskStatusCommand(mem1, t1.id, 'in_review'),
    );
    expect(await taskViews.findOne({ _id: t1.id })).toMatchObject({
      title: 'Task One Edited',
      priority: 'urgent',
      status: 'in_review',
      sourceVersion: 4,
    });
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      taskCounts: { todo: 1, in_progress: 0, in_review: 1, done: 0 },
    });

    // Simulate pending approval on t1 so SetProjectManager also syncs approverIds
    await projector.onApprovalRequestCreated({
      requestId: randomUUID(),
      subjectType: 'task',
      subjectId: t1.id,
    });

    // Rename project -> updates project_list_view and cascades projectName to all task_list_view rows
    await commandBus.execute(
      new UpdateProjectCommand(admin, p1.id, { name: 'Alpha Renamed' }),
    );
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      name: 'Alpha Renamed',
      sourceVersion: 3,
    });
    expect(await taskViews.findOne({ _id: t1.id })).toMatchObject({
      projectName: 'Alpha Renamed',
    });
    expect(await taskViews.findOne({ _id: t2.id })).toMatchObject({
      projectName: 'Alpha Renamed',
    });

    // Set manager -> updates managerName (username fallback), participantIds, and pending approverIds
    await commandBus.execute(new SetProjectManagerCommand(admin, p1.id, pm2Id));
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      managerId: pm2Id,
      managerName: 'pm2_handle',
      memberCount: 3,
      participantIds: [pm2Id, mem1Id, pm1Id],
      sourceVersion: 4,
    });
    expect(await taskViews.findOne({ _id: t1.id })).toMatchObject({
      participantIds: [pm2Id, mem1Id, pm1Id],
      approval: { pending: true, approverIds: [pm2Id] },
    });

    // Queries: visibility, filters, sorting, pagination, response fields
    const outsiderProjects = await queryBus.execute(
      new ListProjectsQuery(outsider, {}),
    );
    expect(outsiderProjects.items).toHaveLength(0);

    const readerProjects = await queryBus.execute(
      new ListProjectsQuery(reader, { sort: 'name', order: 'asc', limit: 1 }),
    );
    expect(readerProjects.items).toHaveLength(1);
    expect(readerProjects.items[0]).toMatchObject({
      id: p1.id,
      name: 'Alpha Renamed',
      managerName: 'pm2_handle',
      myRole: null,
      taskCounts: { todo: 1, in_progress: 0, in_review: 1, done: 0 },
    });
    expect(readerProjects.items[0]).not.toHaveProperty('participantIds');
    expect(readerProjects.items[0]).not.toHaveProperty('sourceVersion');
    expect(readerProjects.pageInfo.hasNext).toBe(true);

    const readerPage2 = await queryBus.execute(
      new ListProjectsQuery(reader, {
        sort: 'name',
        order: 'asc',
        limit: 1,
        cursor: readerProjects.pageInfo.nextCursor!,
      }),
    );
    expect(readerPage2.items[0].id).toBe(p2.id);

    await expect(
      queryBus.execute(new ListTasksQuery(outsider, p1.id, {})),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });

    const taskPage1 = await queryBus.execute(
      new ListTasksQuery(mem1, p1.id, {
        sort: 'number',
        order: 'desc',
        limit: 1,
      }),
    );
    expect(taskPage1.items[0]).toMatchObject({
      id: t2.id,
      projectName: 'Alpha Renamed',
      assigneeName: 'Member One',
      approval: null,
    });
    expect(taskPage1.items[0]).not.toHaveProperty('participantIds');
    expect(taskPage1.items[0]).not.toHaveProperty('sourceVersion');

    const myTasksBeforeRemoval = await queryBus.execute(
      new ListMyTasksQuery(mem1, {}),
    );
    expect(myTasksBeforeRemoval.items.map((x: any) => x.id).sort()).toEqual(
      [t1.id, t2.id].sort(),
    );

    // Remove mem1 with reassignment to pm2 -> removes mem1 from participantIds & reassigns open tasks
    await commandBus.execute(
      new RemoveProjectMemberCommand(admin, p1.id, mem1Id, pm2Id),
    );
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      memberCount: 2,
      participantIds: [pm2Id, pm1Id],
      sourceVersion: 5,
    });
    expect(await taskViews.findOne({ _id: t2.id })).toMatchObject({
      assigneeId: pm2Id,
      assigneeName: 'pm2_handle',
      participantIds: [pm2Id, pm1Id],
      sourceVersion: 3,
    });
    expect(
      (await queryBus.execute(new ListMyTasksQuery(mem1, {}))).items,
    ).toHaveLength(0);

    // Delete task -> deletes row & decrements count
    await commandBus.execute(new DeleteTaskCommand(admin, t2.id));
    expect(await taskViews.findOne({ _id: t2.id })).toBeNull();
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      taskCounts: { todo: 0, in_progress: 0, in_review: 1, done: 0 },
    });

    // Archive, restore, delete project
    await commandBus.execute(new ArchiveProjectCommand(admin, p1.id));
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      status: 'archived',
    });
    await commandBus.execute(new RestoreProjectCommand(admin, p1.id));
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      status: 'active',
    });
    await commandBus.execute(new ArchiveProjectCommand(admin, p1.id));
    await commandBus.execute(new DeleteProjectCommand(admin, p1.id));
    expect(await projectViews.findOne({ _id: p1.id })).toBeNull();
    expect(await taskViews.countDocuments({ projectId: p1.id })).toBe(0);
  });

  it('rolls back source and view writes atomically on abort and enforces stale sourceVersion guard', async () => {
    const adminId = randomUUID();
    const admin = {
      userId: adminId,
      permissions: new Set(['projects:manage-all']),
    };

    const project = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'ATOMIC',
        name: 'Atomic Project',
        managerId: adminId,
      }),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(admin, project.id, {
        typeId: TASK_TYPE_ID,
        title: 'Atomic Task',
      }),
    );

    // Roll back project rename + cascaded task projectName together
    await expect(
      uow.run(async () => {
        await commandBus.execute(
          new UpdateProjectCommand(admin, project.id, {
            name: 'Rolled Back Name',
          }),
        );
        expect(
          await projectViews.findOne(
            { _id: project.id },
            { session: uow.currentSession() },
          ),
        ).toMatchObject({ name: 'Rolled Back Name' });
        expect(
          await taskViews.findOne(
            { _id: task.id },
            { session: uow.currentSession() },
          ),
        ).toMatchObject({ projectName: 'Rolled Back Name' });
        uow.beforeCommit(() => {
          throw new Error('rollback rename');
        });
      }),
    ).rejects.toThrow('rollback rename');

    expect(await projectViews.findOne({ _id: project.id })).toMatchObject({
      name: 'Atomic Project',
      sourceVersion: 1,
    });
    expect(await taskViews.findOne({ _id: task.id })).toMatchObject({
      projectName: 'Atomic Project',
      sourceVersion: 1,
    });

    // Roll back task deletion
    await expect(
      uow.run(async () => {
        await commandBus.execute(new DeleteTaskCommand(admin, task.id));
        uow.beforeCommit(() => {
          throw new Error('rollback delete task');
        });
      }),
    ).rejects.toThrow('rollback delete task');
    expect(await taskViews.findOne({ _id: task.id })).not.toBeNull();
    expect(await projectViews.findOne({ _id: project.id })).toMatchObject({
      taskCounts: { todo: 1, in_progress: 0, in_review: 0, done: 0 },
    });

    // Stale sourceVersion never overwrites newer view data
    await commandBus.execute(
      new UpdateTaskCommand(admin, task.id, { title: 'Version 2 Title' }),
    );
    await projector.onTaskUpdated(
      Task.reconstitute({
        id: task.id,
        projectId: project.id,
        number: 1,
        title: 'Stale Version 1 Title',
        status: 'todo',
        priority: 'low',
        assigneeId: null,
        reporterId: adminId,
        labels: [],
        createdBy: adminId,
        createdAt: task.createdAt,
        updatedAt: '2026-12-01T00:00:00.000Z',
        version: 1,
        deletedAt: null,
      }),
    );
    expect(await taskViews.findOne({ _id: task.id })).toMatchObject({
      title: 'Version 2 Title',
      sourceVersion: 2,
    });
  });

  it('handles RabbitMQ approval_request.created/approved/rejected and user.profile_updated with duplicate and late event guards', async () => {
    const pmId = randomUUID();
    const memberId = randomUUID();
    await connection.db!.collection('users').insertMany([
      { keycloakUserId: pmId, displayName: 'PM Initial', username: 'pm' },
      {
        keycloakUserId: memberId,
        displayName: 'Member Initial',
        username: 'member_user',
      },
    ]);
    const pm = { userId: pmId, permissions: new Set<string>() };
    const member = { userId: memberId, permissions: new Set<string>() };

    const project = await commandBus.execute(
      new CreateProjectCommand(
        { userId: pmId, permissions: new Set(['projects:manage-all']) },
        {
          typeId: PROJECT_TYPE_ID,
          key: 'ASYNC',
          name: 'Async Views',
          managerId: pmId,
        },
      ),
    );
    await commandBus.execute(
      new AddProjectMemberCommand(pm, project.id, memberId),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(member, project.id, {
        typeId: TASK_TYPE_ID,
        title: 'Async Task',
        assigneeId: memberId,
      }),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(member, task.id, 'in_progress'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(member, task.id, 'in_review'),
    );

    // 1. approval_request.created -> pending true + approverIds
    const createdEvt1: EventEnvelope<Record<string, unknown>> = {
      id: randomUUID(),
      type: 'approval_request',
      action: 'created',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T10:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: memberId },
      data: {
        requestId: 'req-round-1',
        subject: { type: 'task', id: task.id, label: 'Async Task' },
        scope: { projectId: project.id, label: 'Async Views' },
        requestedBy: { type: 'user', id: memberId },
        approvers: [pmId],
      },
    };
    await publishEvent('approval_request.created', createdEvt1);
    await until(async () => {
      const row = await taskViews.findOne({ _id: task.id });
      return row?.approval?.pending === true ? row : null;
    });
    expect(await taskViews.findOne({ _id: task.id })).toMatchObject({
      approval: { pending: true, approverIds: [pmId] },
    });

    // Duplicate delivery -> inbox deduplicates cleanly
    await publishEvent('approval_request.created', createdEvt1);
    await delay(250);
    expect(await queueCount(dlq)).toBe(0);

    // 2. approval_request.rejected (t2 > t1) -> status in_progress, approval.pending false
    const rejectEvtId = randomUUID();
    await publishEvent('approval_request.rejected', {
      id: rejectEvtId,
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T10:05:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-round-1',
        subject: { type: 'task', id: task.id },
        decidedBy: pmId,
        note: 'Fix tests',
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: task.id });
      return row?.status === 'in_progress' ? row : null;
    });
    expect(await taskViews.findOne({ _id: task.id })).toMatchObject({
      status: 'in_progress',
      approval: {
        pending: false,
        requestId: 'req-round-1',
        approverIds: [],
      },
    });
    expect(await projectViews.findOne({ _id: project.id })).toMatchObject({
      taskCounts: { todo: 0, in_progress: 1, in_review: 0, done: 0 },
    });

    // 3. Resubmit to in_review (round 2) & receive LATE round-1 created -> MUST NOT overwrite
    await commandBus.execute(
      new ChangeTaskStatusCommand(member, task.id, 'in_review'),
    );
    const lateCreatedId = randomUUID();
    await publishEvent('approval_request.created', {
      id: lateCreatedId,
      type: 'approval_request',
      action: 'created',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T09:59:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: memberId },
      data: {
        requestId: 'req-round-1',
        subject: { type: 'task', id: task.id },
        approvers: ['stale-approver'],
      },
    });
    await until(() =>
      inbox.findOne({ _id: `w-resource-management:${lateCreatedId}` as any }),
    );
    expect((await taskViews.findOne({ _id: task.id }))?.approval).toBeNull();

    // 4. Approve round 2 directly (auto: true, no created event) -> done + approval.pending false
    await publishEvent('approval_request.approved', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T10:10:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-round-2',
        subject: { type: 'task', id: task.id },
        decidedBy: pmId,
        auto: true,
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: task.id });
      return row?.status === 'done' ? row : null;
    });
    expect(await taskViews.findOne({ _id: task.id })).toMatchObject({
      status: 'done',
      approval: { pending: false, approverIds: [] },
    });
    expect(await projectViews.findOne({ _id: project.id })).toMatchObject({
      taskCounts: { todo: 0, in_progress: 0, in_review: 0, done: 1 },
    });

    // 5. user.profile_updated updates both managerName and assigneeName, ignoring late events & supporting blank displayName fallback
    const profileEvt: EventEnvelope<Record<string, unknown>> = {
      id: randomUUID(),
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: '2026-12-09T11:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: memberId },
      data: {
        userId: memberId,
        displayName: 'Member Renamed',
        username: 'member_user',
        profileVersion: 2,
      },
    };
    await publishEvent('user.profile_updated', profileEvt);
    await publishEvent('user.profile_updated', {
      id: randomUUID(),
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: '2026-12-09T11:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        userId: pmId,
        displayName: 'PM Renamed',
        username: 'pm',
        profileVersion: 2,
      },
    });
    await until(async () => {
      const pv = await projectViews.findOne({ _id: project.id });
      const tv = await taskViews.findOne({ _id: task.id });
      return pv?.managerName === 'PM Renamed' &&
        tv?.assigneeName === 'Member Renamed'
        ? true
        : null;
    });

    // Duplicate & late user.profile_updated never overwrite newer name
    await publishEvent('user.profile_updated', profileEvt);
    const lateProfileId = randomUUID();
    await publishEvent('user.profile_updated', {
      id: lateProfileId,
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: '2026-12-09T12:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: memberId },
      data: {
        userId: memberId,
        displayName: 'Older Name',
        username: 'member_user',
        profileVersion: 1,
      },
    });
    await until(() =>
      inbox.findOne({ _id: `w-resource-management:${lateProfileId}` as any }),
    );
    expect(await taskViews.findOne({ _id: task.id })).toMatchObject({
      assigneeName: 'Member Renamed',
      assigneeNameVersion: 2,
    });

    // Newer profile update with blank displayName falls back to username
    await publishEvent('user.profile_updated', {
      id: randomUUID(),
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: '2026-12-09T11:05:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: memberId },
      data: {
        userId: memberId,
        displayName: '   ',
        username: 'member_fallback',
        profileVersion: 3,
      },
    });
    await until(async () => {
      const tv = await taskViews.findOne({ _id: task.id });
      return tv?.assigneeName === 'member_fallback' ? tv : null;
    });

    expect(await queueCount(queue)).toBe(0);
    expect(await queueCount(dlq)).toBe(0);
  });

  it('B2/S4: guards late/reordered user.profile_updated after sync writes, applies same-ms profileVersion, and handles legacy users without profileVersion', async () => {
    const pmId = randomUUID();
    const memId = randomUUID();
    const legacyId = randomUUID();
    await connection.db!.collection('users').insertMany([
      {
        keycloakUserId: pmId,
        displayName: 'PM Latest',
        username: 'pm_user',
        profileVersion: 5,
      },
      {
        keycloakUserId: memId,
        displayName: 'Mem Latest',
        username: 'mem_user',
        profileVersion: 7,
      },
      {
        keycloakUserId: legacyId,
        displayName: 'Legacy User',
        username: 'legacy_user',
      },
    ]);

    const admin = {
      userId: pmId,
      permissions: new Set(['projects:manage-all']),
    };
    const p1 = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'B2N',
        name: 'Name Watermark Project',
        managerId: pmId,
      }),
    );
    await commandBus.execute(new AddProjectMemberCommand(admin, p1.id, memId));
    await commandBus.execute(
      new AddProjectMemberCommand(admin, p1.id, legacyId),
    );
    const t1 = await commandBus.execute(
      new CreateTaskCommand(admin, p1.id, {
        typeId: TASK_TYPE_ID,
        title: 'Task Sync Versioned',
        assigneeId: memId,
      }),
    );
    const tLegacy = await commandBus.execute(
      new CreateTaskCommand(admin, p1.id, {
        typeId: TASK_TYPE_ID,
        title: 'Task Legacy User',
        assigneeId: legacyId,
      }),
    );

    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      managerName: 'PM Latest',
      managerNameVersion: 5,
    });
    expect(await taskViews.findOne({ _id: t1.id })).toMatchObject({
      assigneeName: 'Mem Latest',
      assigneeNameVersion: 7,
    });
    expect(await taskViews.findOne({ _id: tLegacy.id })).toMatchObject({
      assigneeName: 'Legacy User',
      assigneeNameVersion: 0,
    });

    // Late event (even with future timestamp!) NEVER overwrites newer profileVersion
    const stalePmEvtId = randomUUID();
    const staleMemEvtId = randomUUID();
    await publishEvent('user.profile_updated', {
      id: stalePmEvtId,
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: '2026-12-09T23:59:59.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        userId: pmId,
        displayName: 'PM Stale Old',
        username: 'pm_user',
        profileVersion: 3,
      },
    });
    await publishEvent('user.profile_updated', {
      id: staleMemEvtId,
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: '2026-12-09T23:59:59.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: memId },
      data: {
        userId: memId,
        displayName: 'Mem Stale Old',
        username: 'mem_user',
        profileVersion: 7,
      },
    });
    await until(async () => {
      const a = await inbox.findOne({
        _id: `w-resource-management:${stalePmEvtId}` as any,
      });
      const b = await inbox.findOne({
        _id: `w-resource-management:${staleMemEvtId}` as any,
      });
      return a && b ? true : null;
    });
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      managerName: 'PM Latest',
      managerNameVersion: 5,
    });
    expect(await taskViews.findOne({ _id: t1.id })).toMatchObject({
      assigneeName: 'Mem Latest',
      assigneeNameVersion: 7,
    });

    // Same-millisecond rapid profile_updated (profileVersion 8 & 9) both apply; legacy v1 applies over 0
    const sameMs = '2026-12-09T12:00:00.000Z';
    await publishEvent('user.profile_updated', {
      id: randomUUID(),
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: sameMs,
      correlationId: randomUUID(),
      actor: { type: 'user', id: memId },
      data: {
        userId: memId,
        displayName: 'Mem V8',
        username: 'mem_user',
        profileVersion: 8,
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: t1.id });
      return row?.assigneeNameVersion === 8 ? row : null;
    });
    await publishEvent('user.profile_updated', {
      id: randomUUID(),
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: sameMs,
      correlationId: randomUUID(),
      actor: { type: 'user', id: memId },
      data: {
        userId: memId,
        displayName: 'Mem V9 SameMs',
        username: 'mem_user',
        profileVersion: 9,
      },
    });
    await publishEvent('user.profile_updated', {
      id: randomUUID(),
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: sameMs,
      correlationId: randomUUID(),
      actor: { type: 'user', id: legacyId },
      data: {
        userId: legacyId,
        displayName: 'Legacy Upgraded V1',
        username: 'legacy_user',
        profileVersion: 1,
      },
    });
    await until(async () => {
      const row1 = await taskViews.findOne({ _id: t1.id });
      const row2 = await taskViews.findOne({ _id: tLegacy.id });
      return row1?.assigneeName === 'Mem V9 SameMs' &&
        row2?.assigneeName === 'Legacy Upgraded V1'
        ? true
        : null;
    });

    // Reassign open task also copies current users.profileVersion
    await connection
      .db!.collection('users')
      .updateOne(
        { keycloakUserId: legacyId },
        { $set: { displayName: 'Legacy DB V4', profileVersion: 4 } },
      );
    await commandBus.execute(
      new RemoveProjectMemberCommand(admin, p1.id, memId, legacyId),
    );
    expect(await taskViews.findOne({ _id: t1.id })).toMatchObject({
      assigneeId: legacyId,
      assigneeName: 'Legacy DB V4',
      assigneeNameVersion: 4,
    });
  }, 30_000);

  it('B3/S4: derives approverIds from current PM, survives SetProjectManager race & same-ms rounds, and keeps approval state across auto-approve & post-PM-change', async () => {
    const pm1Id = randomUUID();
    const pm2Id = randomUUID();
    const pm3Id = randomUUID();
    const memId = randomUUID();
    const admin = {
      userId: pm1Id,
      permissions: new Set(['projects:manage-all']),
    };
    const mem = { userId: memId, permissions: new Set<string>() };

    const p = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'B3A',
        name: 'Approval Race Project',
        managerId: pm1Id,
      }),
    );
    await commandBus.execute(new AddProjectMemberCommand(admin, p.id, memId));
    const tRace = await commandBus.execute(
      new CreateTaskCommand(mem, p.id, {
        typeId: TASK_TYPE_ID,
        title: 'Race Task',
        assigneeId: memId,
      }),
    );
    const tAuto = await commandBus.execute(
      new CreateTaskCommand(admin, p.id, {
        typeId: TASK_TYPE_ID,
        title: 'Auto Approved Task',
        assigneeId: pm1Id,
      }),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(mem, tRace.id, 'in_progress'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(mem, tRace.id, 'in_review'),
    );

    // 1. Race: SetProjectManager commits BEFORE delayed approval_request.created (which carries stale approvers=[pm1Id])
    await commandBus.execute(new SetProjectManagerCommand(admin, p.id, pm2Id));
    await publishEvent('approval_request.created', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'created',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T10:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: memId },
      data: {
        requestId: 'req-r1',
        subject: { type: 'task', id: tRace.id },
        approvers: [pm1Id],
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: tRace.id });
      return row?.approval?.pending === true ? row : null;
    });
    expect(await taskViews.findOne({ _id: tRace.id })).toMatchObject({
      approval: {
        pending: true,
        requestId: 'req-r1',
        approverIds: [pm2Id],
      },
    });

    // 2. Round 1 rejected -> Round 2 in_review -> SAME-MS created succeeds; stale Round 1 rejected/created ignored
    const sameMs = '2026-12-09T10:05:00.000Z';
    await publishEvent('approval_request.rejected', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: sameMs,
      correlationId: randomUUID(),
      actor: { type: 'user', id: pm2Id },
      data: {
        requestId: 'req-r1',
        subject: { type: 'task', id: tRace.id },
        decidedBy: pm2Id,
        note: 'Please revise',
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: tRace.id });
      return row?.status === 'in_progress' ? row : null;
    });

    await commandBus.execute(
      new ChangeTaskStatusCommand(mem, tRace.id, 'in_review'),
    );
    await publishEvent('approval_request.created', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'created',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: sameMs,
      correlationId: randomUUID(),
      actor: { type: 'user', id: memId },
      data: {
        requestId: 'req-r2',
        subject: { type: 'task', id: tRace.id },
        approvers: [pm2Id],
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: tRace.id });
      return row?.approval?.requestId === 'req-r2' ? row : null;
    });

    // Late Round 1 created AND stale Round 1 approval must BOTH be ignored
    const staleApprovedEvt = randomUUID();
    await publishEvent('approval_request.approved', {
      id: staleApprovedEvt,
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: sameMs,
      correlationId: randomUUID(),
      actor: { type: 'user', id: pm1Id },
      data: {
        requestId: 'req-r1',
        subject: { type: 'task', id: tRace.id },
        decidedBy: pm1Id,
      },
    });
    await until(() =>
      inbox.findOne({
        _id: `w-resource-management:${staleApprovedEvt}` as any,
      }),
    );
    expect(await taskViews.findOne({ _id: tRace.id })).toMatchObject({
      status: 'in_review',
      approval: { pending: true, requestId: 'req-r2', approverIds: [pm2Id] },
    });

    // 3. Round 2 approved + Auto-approved tAuto + subsequent SetProjectManager(pm3Id) match rebuild identically
    await publishEvent('approval_request.approved', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T10:06:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pm2Id },
      data: {
        requestId: 'req-r2',
        subject: { type: 'task', id: tRace.id },
        decidedBy: pm2Id,
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: tRace.id });
      return row?.status === 'done' ? row : null;
    });

    await commandBus.execute(
      new ChangeTaskStatusCommand(admin, tAuto.id, 'in_progress'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(admin, tAuto.id, 'in_review'),
    );
    await publishEvent('approval_request.approved', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T10:07:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pm1Id },
      data: {
        requestId: 'req-auto',
        subject: { type: 'task', id: tAuto.id },
        decidedBy: pm1Id,
        auto: true,
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: tAuto.id });
      return row?.status === 'done' ? row : null;
    });

    // Switch manager to pm3Id AFTER both tasks completed
    await commandBus.execute(new SetProjectManagerCommand(admin, p.id, pm3Id));
    const liveRaceRow = await taskViews.findOne({ _id: tRace.id });
    const liveAutoRow = await taskViews.findOne({ _id: tAuto.id });
    expect(liveRaceRow).toMatchObject({
      approval: {
        pending: false,
        requestId: 'req-r2',
        approverIds: [],
      },
      decidedRequestIds: ['req-r1', 'req-r2'],
    });
    expect(liveAutoRow).toMatchObject({
      approval: {
        pending: false,
        requestId: 'req-auto',
        approverIds: [],
      },
      decidedRequestIds: ['req-auto'],
    });
  }, 30_000);

  it('S3: UpdateTaskHandler serializes with concurrent ArchiveProjectHandler and rejected approval skips archived/deleted projects', async () => {
    const pmId = randomUUID();
    const admin = {
      userId: pmId,
      permissions: new Set(['projects:manage-all']),
    };

    const projectRepo = app!.get<ProjectRepository>(PROJECT_REPOSITORY);
    const taskRepo = app!.get<TaskRepository>(TASK_REPOSITORY);
    const updateTaskHandler = app!.get(NestUpdateTaskHandler);

    const p = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'S3R',
        name: 'Archive Race Project',
        managerId: pmId,
      }),
    );
    const t = await commandBus.execute(
      new CreateTaskCommand(admin, p.id, {
        typeId: TASK_TYPE_ID,
        title: 'Original Task Title',
      }),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(admin, t.id, 'in_progress'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(admin, t.id, 'in_review'),
    );

    // Concurrent UpdateTask vs ArchiveProject using real Mongo RS0 transaction barrier
    let firstFind = true;
    let resolvePaused!: () => void;
    const pausedInUpdate = new Promise<void>((r) => {
      resolvePaused = r;
    });
    let releaseUpdate!: () => void;
    const gateUpdate = new Promise<void>((r) => {
      releaseUpdate = r;
    });
    const origFind = projectRepo.find.bind(projectRepo);
    const findSpy = jest
      .spyOn(projectRepo, 'find')
      .mockImplementation(async (projId) => {
        const result = await origFind(projId);
        if (firstFind && projId === p.id) {
          firstFind = false;
          resolvePaused();
          await gateUpdate;
        }
        return result;
      });

    try {
      const pendingUpdate = updateTaskHandler.execute(
        new UpdateTaskCommand(admin, t.id, { title: 'Race Edit' }),
      );
      await pausedInUpdate;
      await commandBus.execute(new ArchiveProjectCommand(admin, p.id));
      releaseUpdate();
      await expect(pendingUpdate).rejects.toMatchObject({
        code: 'PROJECT_ARCHIVED',
      });
    } finally {
      findSpy.mockRestore();
    }

    const persistedTask = await taskRepo.find(t.id);
    expect(persistedTask?.title).toBe('Original Task Title');

    // Rejected AND approved events for an archived project are ignored (never mutate tasks)
    const rejArchivedEvt = randomUUID();
    await publishEvent('approval_request.rejected', {
      id: rejArchivedEvt,
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T11:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-archived',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
        note: 'Please revise',
      },
    });
    await until(() =>
      inbox.findOne({ _id: `w-resource-management:${rejArchivedEvt}` as any }),
    );
    expect((await taskRepo.find(t.id))?.status).toBe('in_review');

    // Soft-deleted project: rejected event also ignored cleanly
    await commandBus.execute(new DeleteProjectCommand(admin, p.id));
    const rejDeletedEvt = randomUUID();
    await publishEvent('approval_request.rejected', {
      id: rejDeletedEvt,
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T11:01:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-deleted',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
        note: 'Please revise',
      },
    });
    await until(() =>
      inbox.findOne({ _id: `w-resource-management:${rejDeletedEvt}` as any }),
    );
    expect(await taskRepo.find(t.id)).toMatchObject({ status: 'in_review' });
  }, 30_000);

  it('R2: ApplyApprovalDecisionHandler ignores already-decided requestId after resubmit while view.approval is still null (real Mongo rs0 + RabbitMQ)', async () => {
    const pmId = randomUUID();
    const memId = randomUUID();
    const admin = {
      userId: pmId,
      permissions: new Set(['projects:manage-all']),
    };
    const mem = { userId: memId, permissions: new Set<string>() };
    const taskRepo = app!.get<TaskRepository>(TASK_REPOSITORY);

    const p = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'R2R',
        name: 'Residual R2 Project',
        managerId: pmId,
      }),
    );
    await commandBus.execute(new AddProjectMemberCommand(admin, p.id, memId));
    const t = await commandBus.execute(
      new CreateTaskCommand(mem, p.id, {
        typeId: TASK_TYPE_ID,
        title: 'Resubmitted Task',
        assigneeId: memId,
      }),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(mem, t.id, 'in_progress'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(mem, t.id, 'in_review'),
    );

    // Round 1 created -> rejected
    await publishEvent('approval_request.created', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'created',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T12:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: memId },
      data: {
        requestId: 'req-r2-round-1',
        subject: { type: 'task', id: t.id },
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: t.id });
      return row?.approval?.pending === true ? row : null;
    });
    await publishEvent('approval_request.rejected', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T12:01:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-r2-round-1',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
        note: 'Please revise',
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: t.id });
      return row?.status === 'in_progress' ? row : null;
    });

    // Resubmit to in_review -> view.approval becomes null while decidedRequestIds still holds req-r2-round-1
    await commandBus.execute(
      new ChangeTaskStatusCommand(mem, t.id, 'in_review'),
    );
    expect(await taskViews.findOne({ _id: t.id })).toMatchObject({
      status: 'in_review',
      approval: null,
      decidedRequestIds: ['req-r2-round-1'],
    });

    // Before Round 2 approval_request.created arrives, deliver distinct stale round-1 decisions
    const staleApprovedId = randomUUID();
    const staleRejectedId = randomUUID();
    await publishEvent('approval_request.approved', {
      id: staleApprovedId,
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T12:02:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-r2-round-1',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
      },
    });
    await publishEvent('approval_request.rejected', {
      id: staleRejectedId,
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T12:02:01.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-r2-round-1',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
        note: 'Please revise',
      },
    });
    await until(async () => {
      const a = await inbox.findOne({
        _id: `w-resource-management:${staleApprovedId}` as any,
      });
      const r = await inbox.findOne({
        _id: `w-resource-management:${staleRejectedId}` as any,
      });
      return a && r ? true : null;
    });

    expect((await taskRepo.find(t.id))?.status).toBe('in_review');
    expect(await taskViews.findOne({ _id: t.id })).toMatchObject({
      status: 'in_review',
      approval: null,
    });
    expect(
      await connection
        .db!.collection(OUTBOX_COLLECTION)
        .countDocuments({ routingKey: 'task.completed' }),
    ).toBe(0);
  }, 30_000);
});
