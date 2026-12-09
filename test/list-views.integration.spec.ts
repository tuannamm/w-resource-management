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
import { createConnection, type Collection, type Connection } from 'mongoose';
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
import {
  LIST_VIEWS_REBUILD_MIGRATION_ID,
  ListViewsRebuilder,
} from '../src/infrastructure/persistence/mongoose/list-views/list-views.rebuilder';
import { RebuildListViewsMigration } from '../src/infrastructure/persistence/mongoose/migrations/rebuild-list-views.migration';
import { PROJECT_TIMESHEET_MODEL_MIGRATION_ID } from '../src/infrastructure/persistence/mongoose/migrations/reset-project-timesheet-model.migration';
import {
  LEGACY_PENDING_APPROVALS_MIGRATION_ID,
  RESOURCE_MIGRATIONS_COLLECTION,
} from '../src/infrastructure/persistence/mongoose/migrations/reset-legacy-pending-approvals.migration';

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
    | Promise<T | false | null | undefined>
    | T
    | false
    | null
    | undefined,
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
  let rebuilder: ListViewsRebuilder;
  let projectViews: Collection<Record<string, any>>;
  let taskViews: Collection<Record<string, any>>;
  let inbox: Collection;
  const extraConnections: Connection[] = [];

  async function publishEvent(
    routingKey: string,
    envelope: EventEnvelope<Record<string, unknown>>,
  ): Promise<void> {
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
    const mongoUri = new URL(process.env.W1_MONGO_URI!);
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
      APPROVAL_COLLECTION: 'approval_requests',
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
    uow = app.get(UnitOfWork);
    commandBus = app.get(CommandBus);
    queryBus = app.get(QueryBus);
    projector = app.get(LIST_VIEW_PROJECTOR);
    rebuilder = app.get(ListViewsRebuilder);
    projectViews = connection.db!.collection(PROJECT_LIST_VIEW_COLLECTION);
    taskViews = connection.db!.collection(TASK_LIST_VIEW_COLLECTION);
    inbox = connection.db!.collection(INBOX_COLLECTION);
  }, 60_000);

  afterAll(async () => {
    try {
      for (const extra of extraConnections) {
        await extra.dropDatabase().catch(() => undefined);
        await extra.close().catch(() => undefined);
      }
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
      'approval_requests',
      PROJECT_LIST_VIEW_COLLECTION,
      TASK_LIST_VIEW_COLLECTION,
      RESOURCE_MIGRATIONS_COLLECTION,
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
        key: 'RVTWO',
        name: 'Alpha Project',
        managerId: pm1Id,
      }),
    );
    const p2 = await commandBus.execute(
      new CreateProjectCommand(admin, {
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
        title: 'Task One',
        priority: 'high',
        dueDate: '2026-12-20',
        assigneeId: mem1Id,
      }),
    );
    const t2 = await commandBus.execute(
      new CreateTaskCommand(pm1, p1.id, {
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
    await commandBus.execute(
      new ChangeTaskStatusCommand(mem1, t1.id, 'in_progress'),
    );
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
    await commandBus.execute(
      new SetProjectManagerCommand(admin, p1.id, pm2Id),
    );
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
        key: 'ATOMIC',
        name: 'Atomic Project',
        managerId: adminId,
      }),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(admin, project.id, { title: 'Atomic Task' }),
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
    await projector.onTaskUpdated({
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
    });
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
        { key: 'ASYNC', name: 'Async Views', managerId: pmId },
      ),
    );
    await commandBus.execute(
      new AddProjectMemberCommand(pm, project.id, memberId),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(member, project.id, {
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
      version: 1,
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
      version: 1,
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
      version: 1,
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
      version: 1,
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

  it('rebuilds views manually (idempotent & repairs drift) and runs one-time startup RebuildListViewsMigration after legacy migration', async () => {
    // 1. Manual rebuildAll repairs drift & is idempotent without emitting outbox events
    const pmId = randomUUID();
    const memId = randomUUID();
    const now = new Date('2026-12-09T08:00:00.000Z');
    const projId = randomUUID();
    const taskId = randomUUID();
    await connection.db!.collection('users').insertMany([
      { keycloakUserId: pmId, displayName: 'Rebuild PM', username: 'rpm' },
      { keycloakUserId: memId, displayName: '', username: 'rmem_fallback' },
    ]);
    await connection.db!.collection<any>('projects').insertOne({
      _id: projId,
      key: 'RBLD',
      name: 'Rebuild Source',
      status: 'active',
      managerId: pmId,
      managerAssignedBy: pmId,
      managerAssignedAt: now,
      members: [{ userId: memId, addedBy: pmId, addedAt: now }],
      createdBy: pmId,
      createdAt: now,
      updatedAt: now,
      version: 3,
      deletedAt: null,
    });
    await connection.db!.collection<any>('tasks').insertOne({
      _id: taskId,
      projectId: projId,
      number: 1,
      title: 'Rebuild Task',
      status: 'in_review',
      priority: 'high',
      assigneeId: memId,
      reporterId: pmId,
      labels: [],
      createdBy: pmId,
      createdAt: now,
      updatedAt: new Date('2026-12-09T09:00:00.000Z'),
      version: 2,
      deletedAt: null,
    });
    await connection.db!.collection<any>('approval_requests').insertOne({
      _id: 'req-rebuild-1',
      subject: { type: 'task', id: taskId, label: 'Rebuild Task' },
      approvers: [pmId],
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });
    // Seed drifted/stale view docs
    await projectViews.insertOne({ _id: 'stale-proj' } as any);
    await taskViews.insertOne({ _id: 'stale-task' } as any);

    const r1 = await rebuilder.rebuildAll();
    const r2 = await rebuilder.rebuildAll();
    expect(r1).toEqual({ projectsRebuilt: 1, tasksRebuilt: 1 });
    expect(r2).toEqual({ projectsRebuilt: 1, tasksRebuilt: 1 });
    expect(await projectViews.findOne({ _id: 'stale-proj' })).toBeNull();
    expect(await taskViews.findOne({ _id: 'stale-task' })).toBeNull();
    expect(await projectViews.findOne({ _id: projId })).toMatchObject({
      name: 'Rebuild Source',
      managerName: 'Rebuild PM',
      memberCount: 2,
      participantIds: [pmId, memId],
      taskCounts: { todo: 0, in_progress: 0, in_review: 1, done: 0 },
      lastActivityAt: new Date('2026-12-09T09:00:00.000Z'),
      sourceVersion: 3,
    });
    expect(await taskViews.findOne({ _id: taskId })).toMatchObject({
      projectName: 'Rebuild Source',
      key: 'RBLD-1',
      assigneeName: 'rmem_fallback',
      approval: { pending: true, approverIds: [pmId] },
      sourceVersion: 2,
    });
    expect(
      await connection.db!.collection(OUTBOX_COLLECTION).countDocuments(),
    ).toBe(0);

    // 2. Startup AppModule migration runs once after ResetLegacyPendingApprovalsMigration & concurrent startup runs once
    const freshUri = new URL(process.env.W1_MONGO_URI!);
    freshUri.pathname = `/rv2_boot_${randomUUID().replaceAll('-', '')}`;
    const freshConn = await createConnection(freshUri.toString()).asPromise();
    extraConnections.push(freshConn);
    const legacyTaskId = randomUUID();
    const doneTaskId = randomUUID();
    const deletedTaskId = randomUUID();
    await freshConn.db!.collection<any>('users').insertOne({
      keycloakUserId: pmId,
      displayName: 'Boot PM',
      username: 'bootpm',
    });
    await freshConn.db!.collection<any>('projects').insertOne({
      _id: projId,
      key: 'BOOT',
      name: 'Boot Project',
      status: 'active',
      managerId: pmId,
      managerAssignedBy: pmId,
      managerAssignedAt: now,
      members: [],
      createdBy: pmId,
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    });
    await freshConn.db!.collection<any>('tasks').insertMany([
      {
        _id: legacyTaskId,
        projectId: projId,
        number: 1,
        title: 'Legacy review',
        status: 'in_review',
        priority: 'medium',
        assigneeId: null,
        reporterId: pmId,
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
      {
        _id: doneTaskId,
        projectId: projId,
        number: 2,
        title: 'Done task',
        status: 'done',
        priority: 'low',
        assigneeId: pmId,
        reporterId: pmId,
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 2,
        deletedAt: null,
      },
      {
        _id: deletedTaskId,
        projectId: projId,
        number: 3,
        title: 'Deleted task',
        status: 'todo',
        priority: 'low',
        assigneeId: null,
        reporterId: pmId,
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: now,
      },
    ]);
    await freshConn.db!.collection<any>('approval_requests').insertOne({
      _id: 'req-done',
      subject: { type: 'task', id: doneTaskId, label: 'Done task' },
      approvers: [pmId],
      status: 'approved',
      createdAt: now,
      updatedAt: now,
    });

    // The wipe migration is covered by its own suite; here its marker is already set.
    await freshConn.db!.collection(RESOURCE_MIGRATIONS_COLLECTION).insertOne({
      _id: PROJECT_TIMESHEET_MODEL_MIGRATION_ID,
      appliedAt: new Date(),
    } as any);
    const prevMongoUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = freshUri.toString();
    const bootRegistry = await startFakeRegistry();
    const bootApp = await NestFactory.create(
      AppModule.forRoot({
        env: {
          SERVICE_NAME: 'w-resource-management',
          PORT: String(await freePort()),
          HEALTH_PORT: String(await freePort()),
          REGISTRY_URL: `http://127.0.0.1:${bootRegistry.port}`,
          MONGODB_URI: freshUri.toString(),
          RABBITMQ_URI: process.env.RESOURCE_INTEGRATION_RABBITMQ_URI!,
          RABBITMQ_QUEUE: `rv2-boot-${randomUUID().slice(0, 8)}`,
          RABBITMQ_EXCHANGE: `pm.events.rv2boot.${randomUUID().slice(0, 8)}`,
        },
        relay: { intervalMs: 60_000 },
        authorizationChecker: allowNonSeniorManagerChecker,
      }),
      { logger: false, abortOnError: false },
    );

    try {
      await bootApp.init();
      const bootProjViews = freshConn.db!.collection<any>(
        PROJECT_LIST_VIEW_COLLECTION,
      );
      const bootTaskViews = freshConn.db!.collection<any>(
        TASK_LIST_VIEW_COLLECTION,
      );
      // Legacy in_review task was reset to in_progress BEFORE list views were rebuilt
      expect(await bootTaskViews.findOne({ _id: legacyTaskId })).toMatchObject({
        status: 'in_progress',
        sourceVersion: 2,
        approval: null,
      });
      expect(await bootTaskViews.findOne({ _id: doneTaskId })).toMatchObject({
        status: 'done',
        assigneeName: 'Boot PM',
        approval: {
          pending: false,
          requestId: 'req-done',
          approverIds: [],
        },
      });
      expect(await bootTaskViews.findOne({ _id: deletedTaskId })).toBeNull();
      expect(await bootProjViews.findOne({ _id: projId })).toMatchObject({
        taskCounts: { todo: 0, in_progress: 1, in_review: 0, done: 1 },
      });
      expect(
        await freshConn.db!
          .collection(RESOURCE_MIGRATIONS_COLLECTION)
          .findOne({ _id: LEGACY_PENDING_APPROVALS_MIGRATION_ID as any }),
      ).toBeTruthy();
      expect(
        await freshConn.db!
          .collection(RESOURCE_MIGRATIONS_COLLECTION)
          .findOne({ _id: LIST_VIEWS_REBUILD_MIGRATION_ID as any }),
      ).toBeTruthy();
      expect(
        await freshConn.db!.collection(OUTBOX_COLLECTION).countDocuments(),
      ).toBe(0);

      // Rerun skips
      const rerun = await bootApp.get(RebuildListViewsMigration).run();
      expect(rerun).toEqual({
        applied: false,
        projectsRebuilt: 0,
        tasksRebuilt: 0,
      });
    } finally {
      process.env.MONGODB_URI = prevMongoUri;
      await bootApp.close().catch(() => undefined);
      await new Promise<void>((resolve) =>
        bootRegistry.server.close(() => resolve()),
      );
    }

    // 3. Concurrent two-replica migration applies exactly once
    const concUri = new URL(process.env.W1_MONGO_URI!);
    concUri.pathname = `/rv2_conc_${randomUUID().replaceAll('-', '')}`;
    const c1 = await createConnection(concUri.toString()).asPromise();
    const c2 = await createConnection(concUri.toString()).asPromise();
    extraConnections.push(c1, c2);
    await c1.db!.collection<any>('projects').insertOne({
      _id: projId,
      key: 'CONC',
      name: 'Concurrent Rebuild',
      status: 'active',
      managerId: pmId,
      managerAssignedBy: pmId,
      managerAssignedAt: now,
      members: [],
      createdBy: pmId,
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    });
    const rOpts = {
      usersCollection: 'users',
      usersIdField: 'keycloakUserId',
      approvalCollection: 'approval_requests',
    };
    const m1 = new RebuildListViewsMigration(
      c1,
      new ListViewsRebuilder(c1, rOpts),
    );
    const m2 = new RebuildListViewsMigration(
      c2,
      new ListViewsRebuilder(c2, rOpts),
    );
    const results = await Promise.all([m1.run(), m2.run()]);
    expect(results.filter((r) => r.applied)).toEqual([
      { applied: true, projectsRebuilt: 1, tasksRebuilt: 0 },
    ]);
    expect(results.filter((r) => !r.applied)).toEqual([
      { applied: false, projectsRebuilt: 0, tasksRebuilt: 0 },
    ]);
  }, 60_000);

  it('B2/S4: guards late/reordered user.profile_updated after sync writes & rebuild, applies same-ms profileVersion, and handles legacy users without profileVersion', async () => {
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

    const admin = { userId: pmId, permissions: new Set(['projects:manage-all']) };
    const p1 = await commandBus.execute(
      new CreateProjectCommand(admin, {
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
        title: 'Task Sync Versioned',
        assigneeId: memId,
      }),
    );
    const tLegacy = await commandBus.execute(
      new CreateTaskCommand(admin, p1.id, {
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

    // Rebuild preserves exact profileVersions from users (including 0 for legacy)
    await rebuilder.rebuildAll();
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
    await connection.db!.collection('users').updateOne(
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

  it('B3/S4: derives approverIds from current PM, survives SetProjectManager race & same-ms rounds, and matches rebuild on auto-approve & post-PM-change', async () => {
    const pm1Id = randomUUID();
    const pm2Id = randomUUID();
    const pm3Id = randomUUID();
    const memId = randomUUID();
    const admin = { userId: pm1Id, permissions: new Set(['projects:manage-all']) };
    const mem = { userId: memId, permissions: new Set<string>() };

    const p = await commandBus.execute(
      new CreateProjectCommand(admin, {
        key: 'B3A',
        name: 'Approval Race Project',
        managerId: pm1Id,
      }),
    );
    await commandBus.execute(new AddProjectMemberCommand(admin, p.id, memId));
    const tRace = await commandBus.execute(
      new CreateTaskCommand(mem, p.id, { title: 'Race Task', assigneeId: memId }),
    );
    const tAuto = await commandBus.execute(
      new CreateTaskCommand(admin, p.id, { title: 'Auto Approved Task', assigneeId: pm1Id }),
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
      version: 1,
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

    // Seed approval_requests source doc so rebuild test sees accurate source records too
    await connection.db!.collection<any>('approval_requests').insertMany([
      {
        _id: 'req-r1',
        subject: { type: 'task', id: tRace.id, label: 'Race Task' },
        approvers: [pm1Id],
        status: 'pending',
        createdAt: new Date('2026-12-09T10:00:00.000Z'),
        updatedAt: new Date('2026-12-09T10:00:00.000Z'),
      },
    ]);

    // 2. Round 1 rejected -> Round 2 in_review -> SAME-MS created succeeds; stale Round 1 rejected/created ignored
    const sameMs = '2026-12-09T10:05:00.000Z';
    await publishEvent('approval_request.rejected', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'rejected',
      version: 1,
      source: 'w-manage-approval',
      occurredAt: sameMs,
      correlationId: randomUUID(),
      actor: { type: 'user', id: pm2Id },
      data: {
        requestId: 'req-r1',
        subject: { type: 'task', id: tRace.id },
        decidedBy: pm2Id,
      },
    });
    await until(async () => {
      const row = await taskViews.findOne({ _id: tRace.id });
      return row?.status === 'in_progress' ? row : null;
    });
    await connection.db!
      .collection<any>('approval_requests')
      .updateOne(
        { _id: 'req-r1' },
        { $set: { status: 'rejected', updatedAt: new Date(sameMs) } },
      );

    await commandBus.execute(
      new ChangeTaskStatusCommand(mem, tRace.id, 'in_review'),
    );
    await publishEvent('approval_request.created', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'created',
      version: 1,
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
      version: 1,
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
      inbox.findOne({ _id: `w-resource-management:${staleApprovedEvt}` as any }),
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
      version: 1,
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
      version: 1,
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

    await connection.db!.collection<any>('approval_requests').insertMany([
      {
        _id: 'req-r2',
        subject: { type: 'task', id: tRace.id, label: 'Race Task' },
        approvers: [pm2Id],
        status: 'approved',
        createdAt: new Date(sameMs),
        updatedAt: new Date('2026-12-09T10:06:00.000Z'),
      },
      {
        _id: 'req-auto',
        subject: { type: 'task', id: tAuto.id, label: 'Auto Approved Task' },
        approvers: [pm1Id],
        status: 'approved',
        createdAt: new Date('2026-12-09T10:07:00.000Z'),
        updatedAt: new Date('2026-12-09T10:07:00.000Z'),
      },
    ]);

    // Switch manager to pm3Id AFTER both tasks completed
    await commandBus.execute(new SetProjectManagerCommand(admin, p.id, pm3Id));
    const liveRaceRow = await taskViews.findOne({ _id: tRace.id });
    const liveAutoRow = await taskViews.findOne({ _id: tAuto.id });
    expect(liveRaceRow?.approval).toEqual({
      pending: false,
      requestId: 'req-r2',
      approverIds: [],
    });
    expect(liveAutoRow?.approval).toEqual({
      pending: false,
      requestId: 'req-auto',
      approverIds: [],
    });

    await rebuilder.rebuildAll();
    expect(await taskViews.findOne({ _id: tRace.id })).toMatchObject({
      approval: liveRaceRow?.approval,
      decidedRequestIds: ['req-r1', 'req-r2'],
    });
    expect(await taskViews.findOne({ _id: tAuto.id })).toMatchObject({
      approval: liveAutoRow?.approval,
      decidedRequestIds: ['req-auto'],
    });
  }, 30_000);

  it('B4/M2: rebuilds chunked safely under concurrent live writes on empty views and coordinates two slow instances without crashing', async () => {
    const pmId = randomUUID();
    const memId = randomUUID();
    const admin = { userId: pmId, permissions: new Set(['projects:manage-all']) };

    const p1 = await commandBus.execute(
      new CreateProjectCommand(admin, {
        key: 'CONC1',
        name: '$100 Budget Alpha',
        managerId: pmId,
      }),
    );
    const p2 = await commandBus.execute(
      new CreateProjectCommand(admin, {
        key: 'CONC2',
        name: 'Member Race Beta',
        managerId: pmId,
      }),
    );
    const p3 = await commandBus.execute(
      new CreateProjectCommand(admin, {
        key: 'CONC3',
        name: 'Task Count Gamma',
        managerId: pmId,
      }),
    );
    const t2 = await commandBus.execute(
      new CreateTaskCommand(admin, p2.id, { title: 'Task In Beta' }),
    );
    const t3 = await commandBus.execute(
      new CreateTaskCommand(admin, p3.id, { title: '$50 Initial Task' }),
    );
    // Insert malformed legacy date string in approval_requests (M2)
    await connection.db!.collection<any>('approval_requests').insertOne({
      _id: 'req-bad-date',
      subject: { type: 'task', id: t3.id, label: t3.title },
      approvers: [pmId],
      status: 'approved',
      createdAt: 'not-a-date',
      updatedAt: 'also-bad',
    });

    // Wipe both view collections (empty-view Read-A-Write-B race!)
    await projectViews.deleteMany({});
    await taskViews.deleteMany({});

    let injected = false;
    let pNewId: string | undefined;
    const concRebuilder = new ListViewsRebuilder(connection, {
      usersCollection: 'users',
      usersIdField: 'keycloakUserId',
      approvalCollection: 'approval_requests',
      batchSize: 2,
      beforeBatchUpsert: async () => {
        if (injected) return;
        injected = true;
        // Concurrent live writes while views are EMPTY and rebuild holds batch 0 snapshot!
        await commandBus.execute(
          new UpdateProjectCommand(admin, p1.id, { name: 'Live V2 Name' }),
        );
        await commandBus.execute(
          new AddProjectMemberCommand(admin, p2.id, memId),
        );
        await commandBus.execute(
          new CreateTaskCommand(admin, p3.id, { title: 'Concurrent Task' }),
        );
        await commandBus.execute(
          new UpdateTaskCommand(admin, t3.id, { title: 'Live Task V2 Title' }),
        );
        const createdNew = await commandBus.execute(
          new CreateProjectCommand(admin, {
            key: 'CONC4',
            name: 'Brand New During Rebuild',
            managerId: pmId,
          }),
        );
        pNewId = createdNew.id;
      },
    });

    const concResult = await concRebuilder.rebuildAll();
    expect(concResult.projectsRebuilt).toBeGreaterThanOrEqual(3);
    expect(await projectViews.findOne({ _id: p1.id })).toMatchObject({
      name: 'Live V2 Name',
      sourceVersion: 2,
    });
    expect(await projectViews.findOne({ _id: p2.id })).toMatchObject({
      memberCount: 2,
      participantIds: [pmId, memId],
    });
    expect(await taskViews.findOne({ _id: t2.id })).toMatchObject({
      participantIds: [pmId, memId],
    });
    expect(await projectViews.findOne({ _id: p3.id })).toMatchObject({
      taskCounts: { todo: 2, in_progress: 0, in_review: 0, done: 0 },
    });
    expect(await taskViews.findOne({ _id: t3.id })).toMatchObject({
      title: 'Live Task V2 Title',
      sourceVersion: 2,
      approval: { pending: false, requestId: 'req-bad-date', approverIds: [] },
    });
    expect(await projectViews.findOne({ _id: pNewId })).toMatchObject({
      key: 'CONC4',
      name: 'Brand New During Rebuild',
    });

    // Two-instance startup migration with slow Instance 1 (>350ms): Instance 2 skips without crashing!
    const migrationsColl = connection.db!.collection(
      RESOURCE_MIGRATIONS_COLLECTION,
    );
    await migrationsColl.deleteMany({});
    await projectViews.deleteMany({});
    await taskViews.deleteMany({});

    let resolveEntered!: () => void;
    const enteredBatch0 = new Promise<void>((r) => {
      resolveEntered = r;
    });
    let releaseBatch0!: () => void;
    const gateBatch0 = new Promise<void>((r) => {
      releaseBatch0 = r;
    });

    const slowM1 = new RebuildListViewsMigration(
      connection,
      new ListViewsRebuilder(connection, {
        usersCollection: 'users',
        usersIdField: 'keycloakUserId',
        approvalCollection: 'approval_requests',
        batchSize: 2,
        ownerId: 'replica-1',
        afterBatch: async ({ batchIndex }) => {
          if (batchIndex === 0) {
            resolveEntered();
            await gateBatch0;
          }
        },
      }),
    );
    const fastM2 = new RebuildListViewsMigration(
      connection,
      new ListViewsRebuilder(connection, {
        usersCollection: 'users',
        usersIdField: 'keycloakUserId',
        approvalCollection: 'approval_requests',
        batchSize: 2,
        ownerId: 'replica-2',
      }),
    );

    const m1Promise = slowM1.run();
    await enteredBatch0;
    await delay(350);
    const m2Res = await fastM2.run();
    expect(m2Res).toEqual({
      applied: false,
      projectsRebuilt: 0,
      tasksRebuilt: 0,
    });
    releaseBatch0();
    const m1Res = await m1Promise;
    expect(m1Res.applied).toBe(true);
    expect(
      await migrationsColl.findOne({
        _id: LIST_VIEWS_REBUILD_MIGRATION_ID as any,
      }),
    ).toBeTruthy();

    // Expired lease recovery: stale lease doc is stolen atomically by a fresh instance
    await migrationsColl.deleteMany({});
    await migrationsColl.insertOne({
      _id: '2026-12-rebuild-list-views:lease' as any,
      ownerId: 'crashed-replica',
      acquiredAt: new Date(Date.now() - 120_000),
      heartbeatAt: new Date(Date.now() - 120_000),
      expiresAt: new Date(Date.now() - 60_000),
    });
    const m3 = new RebuildListViewsMigration(
      connection,
      new ListViewsRebuilder(connection, {
        usersCollection: 'users',
        usersIdField: 'keycloakUserId',
        approvalCollection: 'approval_requests',
        ownerId: 'replica-3',
      }),
    );
    const m3Res = await m3.run();
    expect(m3Res.applied).toBe(true);
  }, 45_000);

  it('S3: UpdateTaskHandler serializes with concurrent ArchiveProjectHandler and rejected approval skips archived/deleted projects', async () => {
    const pmId = randomUUID();
    const admin = { userId: pmId, permissions: new Set(['projects:manage-all']) };

    const projectRepo = app!.get<ProjectRepository>(PROJECT_REPOSITORY);
    const taskRepo = app!.get<TaskRepository>(TASK_REPOSITORY);
    const updateTaskHandler = app!.get(NestUpdateTaskHandler);

    const p = await commandBus.execute(
      new CreateProjectCommand(admin, {
        key: 'S3R',
        name: 'Archive Race Project',
        managerId: pmId,
      }),
    );
    const t = await commandBus.execute(
      new CreateTaskCommand(admin, p.id, { title: 'Original Task Title' }),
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
      version: 1,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T11:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-archived',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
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
      version: 1,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T11:01:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-deleted',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
      },
    });
    await until(() =>
      inbox.findOne({ _id: `w-resource-management:${rejDeletedEvt}` as any }),
    );
    expect(await taskRepo.find(t.id)).toMatchObject({ status: 'in_review' });
  }, 30_000);

  it('R1: rebuild never clears a concurrent live approval_request.created on equal sourceVersion or initially empty views (real Mongo rs0 + RabbitMQ)', async () => {
    const pmId = randomUUID();
    const admin = { userId: pmId, permissions: new Set(['projects:manage-all']) };

    const p = await commandBus.execute(
      new CreateProjectCommand(admin, {
        key: 'R1R',
        name: 'Residual R1 Project',
        managerId: pmId,
      }),
    );
    const tLive = await commandBus.execute(
      new CreateTaskCommand(admin, p.id, { title: 'Live Populated View Task' }),
    );
    const tEmpty = await commandBus.execute(
      new CreateTaskCommand(admin, p.id, { title: 'Empty View Task' }),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(admin, tLive.id, 'in_progress'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(admin, tLive.id, 'in_review'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(admin, tEmpty.id, 'in_progress'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(admin, tEmpty.id, 'in_review'),
    );

    // Part 1: existing task_list_view row receives live approval_request.created between rebuild read and bulkWrite (equal sourceVersion)
    let injectedLive = false;
    const populatedRebuilder = new ListViewsRebuilder(connection, {
      usersCollection: 'users',
      usersIdField: 'keycloakUserId',
      approvalCollection: 'approval_requests',
      beforeBatchUpsert: async () => {
        if (injectedLive) return;
        injectedLive = true;
        await connection.db!.collection<any>('approval_requests').insertOne({
          _id: 'req-r1-live',
          subject: { type: 'task', id: tLive.id, label: tLive.title },
          approvers: [pmId],
          status: 'pending',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        await publishEvent('approval_request.created', {
          id: randomUUID(),
          type: 'approval_request',
          action: 'created',
          version: 1,
          source: 'w-manage-approval',
          occurredAt: new Date().toISOString(),
          correlationId: randomUUID(),
          actor: { type: 'user', id: pmId },
          data: {
            requestId: 'req-r1-live',
            subject: { type: 'task', id: tLive.id },
          },
        });
        await until(async () => {
          const row = await taskViews.findOne({ _id: tLive.id });
          return row?.approval?.pending === true ? row : null;
        });
      },
    });
    await populatedRebuilder.rebuildAll();
    expect(await taskViews.findOne({ _id: tLive.id })).toMatchObject({
      status: 'in_review',
      sourceVersion: 3,
      approval: {
        pending: true,
        requestId: 'req-r1-live',
        approverIds: [pmId],
      },
    });

    // Part 2: initially empty view + concurrent approval_request.created during rebuild
    await taskViews.deleteMany({ _id: tEmpty.id });
    let injectedEmpty = false;
    const emptyCreatedEvtId = randomUUID();
    const emptyRebuilder = new ListViewsRebuilder(connection, {
      usersCollection: 'users',
      usersIdField: 'keycloakUserId',
      approvalCollection: 'approval_requests',
      beforeBatchUpsert: async () => {
        if (injectedEmpty) return;
        injectedEmpty = true;
        await connection.db!.collection<any>('approval_requests').insertOne({
          _id: 'req-r1-empty',
          subject: { type: 'task', id: tEmpty.id, label: tEmpty.title },
          approvers: [pmId],
          status: 'pending',
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        await publishEvent('approval_request.created', {
          id: emptyCreatedEvtId,
          type: 'approval_request',
          action: 'created',
          version: 1,
          source: 'w-manage-approval',
          occurredAt: new Date().toISOString(),
          correlationId: randomUUID(),
          actor: { type: 'user', id: pmId },
          data: {
            requestId: 'req-r1-empty',
            subject: { type: 'task', id: tEmpty.id },
          },
        });
        await until(() =>
          inbox.findOne({
            _id: `w-resource-management:${emptyCreatedEvtId}` as any,
          }),
        );
      },
    });
    await emptyRebuilder.rebuildAll();
    expect(await taskViews.findOne({ _id: tEmpty.id })).toMatchObject({
      status: 'in_review',
      sourceVersion: 3,
      approval: {
        pending: true,
        requestId: 'req-r1-empty',
        approverIds: [pmId],
      },
    });
  }, 30_000);

  it('R2: ApplyApprovalDecisionHandler ignores already-decided requestId after resubmit while view.approval is still null (real Mongo rs0 + RabbitMQ)', async () => {
    const pmId = randomUUID();
    const memId = randomUUID();
    const admin = { userId: pmId, permissions: new Set(['projects:manage-all']) };
    const mem = { userId: memId, permissions: new Set<string>() };
    const taskRepo = app!.get<TaskRepository>(TASK_REPOSITORY);

    const p = await commandBus.execute(
      new CreateProjectCommand(admin, {
        key: 'R2R',
        name: 'Residual R2 Project',
        managerId: pmId,
      }),
    );
    await commandBus.execute(new AddProjectMemberCommand(admin, p.id, memId));
    const t = await commandBus.execute(
      new CreateTaskCommand(mem, p.id, { title: 'Resubmitted Task', assigneeId: memId }),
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
      version: 1,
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
      version: 1,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T12:01:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-r2-round-1',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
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
      version: 1,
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
      version: 1,
      source: 'w-manage-approval',
      occurredAt: '2026-12-09T12:02:01.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pmId },
      data: {
        requestId: 'req-r2-round-1',
        subject: { type: 'task', id: t.id },
        decidedBy: pmId,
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
      await connection.db!
        .collection(OUTBOX_COLLECTION)
        .countDocuments({ routingKey: 'task.completed' }),
    ).toBe(0);
  }, 30_000);
});
