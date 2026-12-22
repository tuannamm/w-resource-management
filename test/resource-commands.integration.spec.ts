import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  ClientProxyFactory,
  Transport,
  type ClientProxy,
  type MicroserviceOptions,
} from '@nestjs/microservices';
import * as amqp from 'amqplib';
import type { Collection, Connection } from 'mongoose';
import { firstValueFrom } from 'rxjs';
import {
  UnitOfWork,
  getDatabaseConnectionToken,
  getEntityDefinition,
} from '@lib-infrastructure/database';
import {
  INBOX_COLLECTION,
  OUTBOX_COLLECTION,
  type CommandEnvelope,
} from '@lib-infrastructure/events';
import {
  COMMAND_HEADER,
  COMMAND_VERSION_HEADER,
  startRabbitMQ,
} from '@lib-infrastructure/rabbitmq';
import { allowNonSeniorManagerChecker } from '../src/application/ports/authorization.ports';
import { AppModule } from '../src/app.module';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import type {
  ProjectRepository,
  TaskRepository,
} from '../src/application/ports/resource.ports';
import { ResourceCommandReader } from '../src/application/ports/resource-command-reader.port';
import { ResourceCommandReceipts } from '../src/application/ports/resource-command-receipts.port';
import { ResourceCommandReceiptPersistenceEntity } from '../src/infrastructure/persistence/mongoose/resource-command-receipt-persistence.entity';
import { ResourceCommandsController } from '../src/presentation/commands/resource-commands.controller';
import { Project } from '../src/domain/project/project';
import { Task } from '../src/domain/task/task';
import { createResourceTestIndexes } from './index-specs';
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

describe('resource commands (real Mongo replica set and RabbitMQ)', () => {
  const savedEnv = { ...process.env };
  const suffix = randomUUID().slice(0, 8);
  const exchange = `pm.events.resource.${suffix}`;
  const queue = `w-resource-management.resource.${suffix}`;
  const dlx = `${queue}.dlx`;
  const dlq = `${queue}.dlq`;
  const observerQueue = `resource-observer.${suffix}`;
  let registryServer: HttpServer | undefined;
  let app: INestApplication | undefined;
  let tcpClient: ClientProxy | undefined;
  let amqpConn: amqp.ChannelModel | undefined;
  let amqpChannel: amqp.Channel | undefined;
  let connection: Connection;
  let projects: ProjectRepository;
  let tasks: TaskRepository;
  let outbox: Collection;
  let inbox: Collection;
  beforeAll(async () => {
    const mongoUri = new URL(requireTestEnv('W1_MONGO_URI'));
    mongoUri.pathname = `/rm1_approval_flow_${suffix}`;
    const rabbitUri = process.env.RESOURCE_INTEGRATION_RABBITMQ_URI!;

    const registryPort = await freePort();
    registryServer = createHttpServer((req, res) => {
      if (req.method === 'PUT' && req.url?.startsWith('/v1/instances/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ heartbeatIntervalMs: 30_000 }));
        return;
      }
      if (req.method === 'DELETE' && req.url?.startsWith('/v1/instances/')) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ instances: [] }));
    });
    await new Promise<void>((resolve) =>
      registryServer!.listen(registryPort, '127.0.0.1', resolve),
    );

    const healthPort = await freePort();
    const tcpPort = await freePort();

    Object.assign(process.env, {
      SERVICE_NAME: 'w-resource-management',
      PORT: String(tcpPort),
      HEALTH_PORT: String(healthPort),
      HEALTH_HOST: '127.0.0.1',
      RESOURCE_HOST: '127.0.0.1',
      SERVICE_ADVERTISE_HOST: '127.0.0.1',
      REGISTRY_URL: `http://127.0.0.1:${registryPort}`,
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
    await amqpChannel.assertQueue(observerQueue, { durable: false });
    await amqpChannel.bindQueue(observerQueue, exchange, 'resource.*');
    await amqpChannel.bindQueue(observerQueue, exchange, 'task.*');
    await amqpChannel.bindQueue(observerQueue, exchange, 'project.*');

    app = await NestFactory.create(
      AppModule.forRoot({
        relay: { intervalMs: 50 },
        authorizationChecker: allowNonSeniorManagerChecker,
      }),
      { logger: false, abortOnError: false },
    );
    app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: tcpPort },
    });
    await app.init();
    await startRabbitMQ(app);
    await app.startAllMicroservices();

    tcpClient = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: tcpPort },
    });
    await tcpClient.connect();

    connection = app.get(getDatabaseConnectionToken());

    await createResourceTestIndexes(connection);

    projects = new MongoProjectRepository(connection, app.get(UnitOfWork));
    tasks = new MongoTaskRepository(connection, app.get(UnitOfWork));

    outbox = connection.db!.collection(OUTBOX_COLLECTION);
    inbox = connection.db!.collection(INBOX_COLLECTION);
  }, 60_000);

  afterAll(async () => {
    try {
      await tcpClient?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await app?.close();
    } finally {
      try {
        if (amqpChannel) {
          await amqpChannel.deleteQueue(observerQueue).catch(() => undefined);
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
  });

  beforeEach(async () => {
    for (const name of [
      'projects',
      'tasks',
      'project_list_view',
      'task_list_view',
      'users',
      'resource_command_receipts',
      OUTBOX_COLLECTION,
      INBOX_COLLECTION,
    ])
      await connection.db!.collection(name).deleteMany({});
    await amqpChannel!.purgeQueue(observerQueue);
  });

  const now = '2026-12-16T08:00:00.000Z';
  const workflowActor = (permissions: readonly string[] = ['workflows:manage']) => ({
    userId: randomUUID(),
    issuer: 'http://localhost:8081/realms/pm',
    permissions: new Set(permissions),
  });
  const rpcUser = (permissions?: readonly string[]) =>
    permissions === undefined
      ? undefined
      : {
          sub: randomUUID(),
          iss: 'http://localhost:8081/realms/pm',
          permissions: [...permissions],
        };
  async function seed() {
    const projectId = randomUUID(),
      oldManagerId = randomUUID(),
      newManagerId = randomUUID();
    await projects.create(
      Project.reconstitute({
        id: projectId,
        key: 'WF2',
        name: 'Resource commands',
        status: 'active',
        managerId: oldManagerId,
        managerAssignedBy: oldManagerId,
        managerAssignedAt: now,
        members: [
          { userId: newManagerId, addedBy: oldManagerId, addedAt: now },
        ],
        createdBy: oldManagerId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }),
    );
    await connection.db!.collection('users').insertOne({
      keycloakUserId: newManagerId,
      displayName: 'New Manager',
      status: 'active',
    });
    return { projectId, oldManagerId, newManagerId };
  }

  function envelope(
    pattern: string,
    data: Record<string, unknown>,
  ): CommandEnvelope<Record<string, unknown>> {
    return {
      id: randomUUID(),
      pattern,
      version: 1,
      source: 'w-manage-workflow',
      target: 'w-resource-management',
      occurredAt: new Date().toISOString(),
      correlationId: randomUUID(),
      causationId: randomUUID(),
      actor: { type: 'user', id: randomUUID() },
      data: { expiresAt: new Date(Date.now() + 60_000).toISOString(), ...data },
    };
  }

  async function send(command: CommandEnvelope<Record<string, unknown>>) {
    amqpChannel!.sendToQueue(
      queue,
      Buffer.from(JSON.stringify({ pattern: command.pattern, data: command })),
      {
        contentType: 'application/json',
        persistent: true,
        headers: { [COMMAND_HEADER]: 1, [COMMAND_VERSION_HEADER]: 1 },
      },
    );
  }

  async function result(command: CommandEnvelope<Record<string, unknown>>) {
    return until(async () => {
      const row = await outbox.findOne({
        routingKey: `${command.pattern}_result`,
        'envelope.causationId': command.causationId,
      });
      return row?.envelope;
    });
  }

  it('changes the PM once, preserves approval participant updates and propagates correlation and causation through RabbitMQ', async () => {
    const { projectId, oldManagerId, newManagerId } = await seed();
    const command = envelope('resource.change_project_manager', {
      projectId,
      newManagerId,
      expectedCurrentManagerId: oldManagerId,
    });
    await send(command);
    expect(await result(command)).toMatchObject({
      correlationId: command.correlationId,
      causationId: command.causationId,
      data: { ok: true, alreadyDone: false, previousManagerId: oldManagerId },
    });
    expect(await projects.find(projectId)).toMatchObject({
      managerId: newManagerId,
      version: 2,
    });
    await send(command);
    const repeated = {
      ...command,
      id: randomUUID(),
      causationId: randomUUID(),
    };
    await send(repeated);
    expect(await result(repeated)).toMatchObject({
      data: { ok: true, alreadyDone: true, previousManagerId: oldManagerId },
    });
    expect(
      await outbox.countDocuments({ routingKey: 'project.manager_changed' }),
    ).toBe(1);
    expect(
      await outbox.countDocuments({
        'envelope.pattern': 'approval.update_participants',
      }),
    ).toBe(1);
    expect(
      await outbox.countDocuments({
        routingKey: 'resource.change_project_manager_result',
      }),
    ).toBe(2);
    expect(await inbox.countDocuments({ eventId: command.id })).toBe(1);
    await until(async () => {
      const message = await amqpChannel!.get(observerQueue, { noAck: true });
      if (!message) return false;
      const event = JSON.parse(message.content.toString()).data;
      return (
        event.action === 'change_project_manager_result' &&
        event.causationId === command.causationId
      );
    });
  });

  it('returns MANAGER_CHANGED without changing state or publishing the normal event', async () => {
    const { projectId, newManagerId } = await seed();
    const command = envelope('resource.change_project_manager', {
      projectId,
      newManagerId,
      expectedCurrentManagerId: randomUUID(),
    });
    await send(command);
    expect(await result(command)).toMatchObject({
      data: { ok: false, error: { code: 'MANAGER_CHANGED' } },
    });
    expect(await projects.find(projectId)).toMatchObject({ version: 1 });
    expect(
      await outbox.countDocuments({ routingKey: 'project.manager_changed' }),
    ).toBe(0);
  });

  it('rejects a new PM who is not a member and exposes member names and active status through the authorized RPC', async () => {
    const { projectId, oldManagerId, newManagerId } = await seed();
    expect(
      await firstValueFrom(
        tcpClient!.send('resource.users.managedProjects', {
          userId: oldManagerId,
          user: rpcUser(['workflows:manage']),
        }),
      ),
    ).toEqual({
      items: [
        {
          projectId,
          key: 'WF2',
          name: 'Resource commands',
          members: [
            { userId: newManagerId, name: 'New Manager', active: true },
          ],
        },
      ],
    });
    const nonmemberId = randomUUID();
    await connection
      .db!.collection('users')
      .insertOne({ keycloakUserId: nonmemberId, status: 'active' });
    const command = envelope('resource.change_project_manager', {
      projectId,
      newManagerId: nonmemberId,
      expectedCurrentManagerId: oldManagerId,
    });
    await send(command);
    expect(await result(command)).toMatchObject({
      data: { ok: false, error: { code: 'MEMBER_NOT_FOUND' } },
    });
    expect(await projects.find(projectId)).toMatchObject({
      managerId: oldManagerId,
      version: 1,
    });
  });

  it('reassigns former PM tasks to the current PM, skips done tasks, and remains idempotent', async () => {
    const { projectId, oldManagerId, newManagerId } = await seed();
    const taskIds = [randomUUID(), randomUUID(), randomUUID()];
    for (const [index, id] of taskIds.entries())
      await tasks.create(
        Task.reconstitute({
          id,
          projectId,
          number: index + 1,
          title: 'Assigned to old PM',
          status: index === 2 ? 'done' : 'todo',
          assigneeId: oldManagerId,
          reporterId: oldManagerId,
          priority: 'medium',
          labels: [],
          createdBy: oldManagerId,
          createdAt: now,
          updatedAt: now,
          version: 1,
          deletedAt: null,
        }),
      );
    const change = envelope('resource.change_project_manager', {
      projectId,
      newManagerId,
      expectedCurrentManagerId: oldManagerId,
    });
    await send(change);
    await result(change);
    const command = envelope('resource.reassign_user_tasks_to_managers', {
      userId: oldManagerId,
    });
    await send(command);
    const firstResult = await result(command);
    expect(firstResult).toMatchObject({
      correlationId: command.correlationId,
      causationId: command.causationId,
      data: { ok: true, reassignedCount: 2 },
    });
    expect(firstResult.data.assignments).toHaveLength(2);
    expect(firstResult.data.assignments).toEqual(
      expect.arrayContaining([
        {
          taskId: taskIds[0],
          previousAssigneeId: oldManagerId,
          newAssigneeId: newManagerId,
        },
        {
          taskId: taskIds[1],
          previousAssigneeId: oldManagerId,
          newAssigneeId: newManagerId,
        },
      ]),
    );
    expect(await tasks.find(taskIds[0])).toMatchObject({
      assigneeId: newManagerId,
      version: 2,
    });
    expect(await tasks.find(taskIds[1])).toMatchObject({
      assigneeId: newManagerId,
      version: 2,
    });
    expect(await tasks.find(taskIds[2])).toMatchObject({
      assigneeId: oldManagerId,
      version: 1,
    });
    await send(command);
    const repeated = {
      ...command,
      id: randomUUID(),
      causationId: randomUUID(),
    };
    await send(repeated);
    expect(await result(repeated)).toMatchObject({
      data: { ok: true, reassignedCount: 0, assignments: [] },
    });
    expect(await outbox.countDocuments({ routingKey: 'task.assigned' })).toBe(
      2,
    );
    expect(
      await outbox.countDocuments({
        routingKey: 'resource.reassign_user_tasks_to_managers_result',
      }),
    ).toBe(2);
  });
  async function seedTask(projectId: string, assigneeId: string, number = 1) {
    const id = randomUUID();
    await tasks.create(
      Task.reconstitute({
        id,
        projectId,
        number,
        title: 'Reassignment guard',
        status: 'todo',
        assigneeId,
        reporterId: assigneeId,
        priority: 'medium',
        labels: [],
        createdBy: assigneeId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }),
    );
    return id;
  }

  it.each(['change', 'reassign'])(
    'fences an expired %s command before user locks or resource effects',
    async (kind) => {
      const { projectId, oldManagerId, newManagerId } = await seed();
      const taskId = await seedTask(projectId, oldManagerId);
      const expiresAt = new Date(Date.now() - 1000).toISOString();
      const command =
        kind === 'change'
          ? envelope('resource.change_project_manager', {
              projectId,
              newManagerId,
              expectedCurrentManagerId: oldManagerId,
              expiresAt,
            })
          : envelope('resource.reassign_user_tasks_to_managers', {
              userId: oldManagerId,
              expiresAt,
            });
      await send(command);
      expect(await result(command)).toMatchObject({
        correlationId: command.correlationId,
        causationId: command.causationId,
        data: { ok: false, error: { code: 'EXPIRED' } },
      });
      expect(await projects.find(projectId)).toMatchObject({
        managerId: oldManagerId,
        version: 1,
      });
      expect(await tasks.find(taskId)).toMatchObject({
        assigneeId: oldManagerId,
        version: 1,
      });
      expect(
        await connection
          .db!.collection('users')
          .countDocuments({ resourceAssignmentLockSeq: { $exists: true } }),
      ).toBe(0);
      expect(
        await outbox.countDocuments({
          routingKey: { $in: ['project.manager_changed', 'task.assigned'] },
        }),
      ).toBe(0);
      expect(
        await outbox.countDocuments({
          'envelope.pattern': 'approval.update_participants',
        }),
      ).toBe(0);
      expect(await inbox.countDocuments({ eventId: command.id })).toBe(1);
    },
  );

  it.each(['disabled', 'missing', 'unknown'])(
    'rejects a replacement PM whose stored user status is %s after start validation',
    async (status) => {
      const { projectId, oldManagerId, newManagerId } = await seed();
      const controller = app!.get(ResourceCommandsController);
      expect(
        (
          await controller.managedProjects(
            { userId: oldManagerId },
            workflowActor(),
          )
        ).items[0].members[0].active,
      ).toBe(true);
      if (status === 'missing')
        await connection
          .db!.collection('users')
          .deleteOne({ keycloakUserId: newManagerId });
      else if (status === 'unknown')
        await connection
          .db!.collection('users')
          .updateOne(
            { keycloakUserId: newManagerId },
            { $unset: { status: '' } },
          );
      else
        await connection
          .db!.collection('users')
          .updateOne({ keycloakUserId: newManagerId }, { $set: { status } });
      expect(
        (
          await controller.managedProjects(
            { userId: oldManagerId },
            workflowActor(),
          )
        ).items[0].members[0].active,
      ).toBe(false);
      const command = envelope('resource.change_project_manager', {
        projectId,
        newManagerId,
        expectedCurrentManagerId: oldManagerId,
      });
      await send(command);
      expect(await result(command)).toMatchObject({
        data: { ok: false, error: { code: 'MANAGER_INACTIVE' } },
      });
      expect(await projects.find(projectId)).toMatchObject({
        managerId: oldManagerId,
        version: 1,
      });
      expect(
        await outbox.countDocuments({ routingKey: 'project.manager_changed' }),
      ).toBe(0);
      expect(
        await outbox.countDocuments({
          'envelope.pattern': 'approval.update_participants',
        }),
      ).toBe(0);
    },
  );

  it('rejects all reassignment when any target PM becomes inactive before execution', async () => {
    const { projectId, oldManagerId, newManagerId } = await seed();
    const change = envelope('resource.change_project_manager', {
      projectId,
      newManagerId,
      expectedCurrentManagerId: oldManagerId,
    });
    await send(change);
    await result(change);
    const secondManagerId = randomUUID(),
      secondProjectId = randomUUID();
    await connection
      .db!.collection('users')
      .insertOne({ keycloakUserId: secondManagerId, status: 'disabled' });
    const firstProject = (await projects.find(projectId))!;
    await projects.create(
      Project.reconstitute({
        ...firstProject.toSnapshot(),
        id: secondProjectId,
        key: 'WF2OTHER',
        managerId: secondManagerId,
      }),
    );
    const taskIds = [
      await seedTask(projectId, oldManagerId),
      await seedTask(secondProjectId, oldManagerId),
    ];
    const command = envelope('resource.reassign_user_tasks_to_managers', {
      userId: oldManagerId,
    });
    await send(command);
    expect(await result(command)).toMatchObject({
      data: { ok: false, error: { code: 'MANAGER_INACTIVE' } },
    });
    for (const id of taskIds)
      expect(await tasks.find(id)).toMatchObject({
        assigneeId: oldManagerId,
        version: 1,
      });
    expect(await outbox.countDocuments({ routingKey: 'task.assigned' })).toBe(
      0,
    );
  });

  it('retries a stale user-status snapshot and rejects a concurrently disabled replacement PM', async () => {
    const { projectId, oldManagerId, newManagerId } = await seed();
    const reader = app!.get(ResourceCommandReader);
    const original = reader.requireActiveUser.bind(reader);
    let reached!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const guard = jest
      .spyOn(reader, 'requireActiveUser')
      .mockImplementationOnce(async (userId) => {
        reached();
        await gate;
        await original(userId);
      });
    try {
      const command = envelope('resource.change_project_manager', {
        projectId,
        newManagerId,
        expectedCurrentManagerId: oldManagerId,
      });
      await send(command);
      await ready;
      await connection
        .db!.collection('users')
        .updateOne(
          { keycloakUserId: newManagerId },
          { $set: { status: 'disabled' } },
        );
      release();
      expect(await result(command)).toMatchObject({
        data: { ok: false, error: { code: 'MANAGER_INACTIVE' } },
      });
      expect(guard.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(await projects.find(projectId)).toMatchObject({
        managerId: oldManagerId,
        version: 1,
      });
      expect(
        await outbox.countDocuments({ routingKey: 'project.manager_changed' }),
      ).toBe(0);
    } finally {
      release();
      guard.mockRestore();
    }
  });

  it('restores only open tasks still assigned to the new assignee, records skips, enforces expiry, and remains idempotent', async () => {
    const { projectId, oldManagerId, newManagerId } = await seed();
    const change = envelope('resource.change_project_manager', {
      projectId,
      newManagerId,
      expectedCurrentManagerId: oldManagerId,
    });
    await send(change);
    await result(change);
    await connection.db!.collection('users').insertOne({
      keycloakUserId: oldManagerId,
      displayName: 'Old Manager',
      status: 'disabled',
    });

    const thirdUserId = randomUUID();
    const eligibleId = randomUUID();
    const inReviewId = randomUUID();
    const closedId = randomUUID();
    const movedId = randomUUID();
    const missingId = randomUUID();
    const specs: Array<{
      id: string;
      number: number;
      status: 'todo' | 'in_review' | 'done';
      assigneeId: string;
    }> = [
      { id: eligibleId, number: 1, status: 'todo', assigneeId: newManagerId },
      {
        id: inReviewId,
        number: 2,
        status: 'in_review',
        assigneeId: newManagerId,
      },
      { id: closedId, number: 3, status: 'done', assigneeId: newManagerId },
      { id: movedId, number: 4, status: 'todo', assigneeId: thirdUserId },
    ];
    for (const spec of specs) {
      await tasks.create(
        Task.reconstitute({
          id: spec.id,
          projectId,
          number: spec.number,
          title: `Task ${spec.number}`,
          status: spec.status,
          assigneeId: spec.assigneeId,
          reporterId: oldManagerId,
          priority: 'medium',
          labels: [],
          createdBy: oldManagerId,
          createdAt: now,
          updatedAt: now,
          version: 1,
          deletedAt: null,
        }),
      );
    }

    const assignments = [
      eligibleId,
      inReviewId,
      closedId,
      movedId,
      missingId,
    ].map((taskId) => ({
      taskId,
      previousAssigneeId: oldManagerId,
      newAssigneeId: newManagerId,
    }));

    const expiredKey = randomUUID();
    const expired = envelope('resource.restore_task_assignees', {
      assignments,
      operationKey: expiredKey,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    await send(expired);
    expect(await result(expired)).toMatchObject({
      correlationId: expired.correlationId,
      causationId: expired.causationId,
      data: { ok: false, error: { code: 'EXPIRED' } },
    });
    expect(await outbox.countDocuments({ routingKey: 'task.assigned' })).toBe(
      0,
    );
    expect(
      await connection
        .db!.collection('resource_command_receipts')
        .findOne({ _id: expiredKey as never }),
    ).toMatchObject({
      operationKey: expiredKey,
      command: 'resource.restore_task_assignees',
      resultPayload: { ok: false, error: { code: 'EXPIRED' } },
    });
    expect(await inbox.countDocuments({ eventId: expired.id })).toBe(1);

    const restoreKey = randomUUID();
    const command = envelope('resource.restore_task_assignees', {
      assignments,
      operationKey: restoreKey,
    });
    await send(command);
    const restoredResult = await result(command);
    expect(restoredResult).toMatchObject({
      correlationId: command.correlationId,
      causationId: command.causationId,
      data: { ok: true },
    });
    expect(restoredResult.data.restored).toHaveLength(2);
    expect(restoredResult.data.restored).toEqual(
      expect.arrayContaining([eligibleId, inReviewId]),
    );
    expect(restoredResult.data.skipped).toHaveLength(3);
    expect(restoredResult.data.skipped).toEqual(
      expect.arrayContaining([
        { taskId: closedId, reason: 'TASK_CLOSED' },
        { taskId: movedId, reason: 'ASSIGNEE_CHANGED' },
        { taskId: missingId, reason: 'TASK_NOT_FOUND' },
      ]),
    );

    await until(async () => {
      const message = await amqpChannel!.get(observerQueue, { noAck: true });
      if (!message) return false;
      const event = JSON.parse(message.content.toString()).data;
      return (
        event.action === 'restore_task_assignees_result' &&
        event.causationId === command.causationId
      );
    });

    expect(await tasks.find(eligibleId)).toMatchObject({
      assigneeId: oldManagerId,
      version: 2,
    });
    expect(await tasks.find(inReviewId)).toMatchObject({
      assigneeId: oldManagerId,
      version: 2,
    });
    expect(await tasks.find(closedId)).toMatchObject({
      assigneeId: newManagerId,
      version: 1,
    });
    expect(await tasks.find(movedId)).toMatchObject({
      assigneeId: thirdUserId,
      version: 1,
    });
    expect(await outbox.countDocuments({ routingKey: 'task.assigned' })).toBe(
      2,
    );
    expect(await inbox.countDocuments({ eventId: command.id })).toBe(1);

    await send(command);
    const secondRun = envelope('resource.restore_task_assignees', {
      assignments: assignments.slice(0, 2),
    });
    await send(secondRun);
    const secondResult = await result(secondRun);
    expect(secondResult).toMatchObject({
      correlationId: secondRun.correlationId,
      causationId: secondRun.causationId,
      data: { ok: true, restored: [] },
    });
    expect(secondResult.data.skipped).toHaveLength(2);
    expect(secondResult.data.skipped).toEqual(
      expect.arrayContaining([
        { taskId: eligibleId, reason: 'ASSIGNEE_CHANGED' },
        { taskId: inReviewId, reason: 'ASSIGNEE_CHANGED' },
      ]),
    );
    expect(await outbox.countDocuments({ routingKey: 'task.assigned' })).toBe(
      2,
    );
    expect(
      await outbox.countDocuments({
        routingKey: 'resource.restore_task_assignees_result',
      }),
    ).toBe(3);
  });

  it('allows an inactive previous PM only with allowInactiveManager during compensation while preserving other guards', async () => {
    const { projectId, oldManagerId, newManagerId } = await seed();
    const forward = envelope('resource.change_project_manager', {
      projectId,
      newManagerId,
      expectedCurrentManagerId: oldManagerId,
    });
    await send(forward);
    expect(await result(forward)).toMatchObject({
      data: { ok: true, alreadyDone: false, previousManagerId: oldManagerId },
    });
    await connection.db!.collection('users').insertOne({
      keycloakUserId: oldManagerId,
      displayName: 'Inactive Old Manager',
      status: 'disabled',
    });

    const withoutFlag = envelope('resource.change_project_manager', {
      projectId,
      newManagerId: oldManagerId,
      expectedCurrentManagerId: newManagerId,
    });
    await send(withoutFlag);
    expect(await result(withoutFlag)).toMatchObject({
      data: { ok: false, error: { code: 'MANAGER_INACTIVE' } },
    });
    expect(await projects.find(projectId)).toMatchObject({
      managerId: newManagerId,
      version: 2,
    });

    const wrongExpected = envelope('resource.change_project_manager', {
      projectId,
      newManagerId: oldManagerId,
      expectedCurrentManagerId: randomUUID(),
      allowInactiveManager: true,
    });
    await send(wrongExpected);
    expect(await result(wrongExpected)).toMatchObject({
      data: { ok: false, error: { code: 'MANAGER_CHANGED' } },
    });

    const expiredCompensate = envelope('resource.change_project_manager', {
      projectId,
      newManagerId: oldManagerId,
      expectedCurrentManagerId: newManagerId,
      allowInactiveManager: true,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    await send(expiredCompensate);
    expect(await result(expiredCompensate)).toMatchObject({
      data: { ok: false, error: { code: 'EXPIRED' } },
    });

    const compensate = envelope('resource.change_project_manager', {
      projectId,
      newManagerId: oldManagerId,
      expectedCurrentManagerId: newManagerId,
      allowInactiveManager: true,
    });
    await send(compensate);
    expect(await result(compensate)).toMatchObject({
      correlationId: compensate.correlationId,
      causationId: compensate.causationId,
      data: { ok: true, alreadyDone: false, previousManagerId: newManagerId },
    });
    expect(await projects.find(projectId)).toMatchObject({
      managerId: oldManagerId,
      version: 3,
    });
    expect(
      await outbox.countDocuments({ routingKey: 'project.manager_changed' }),
    ).toBe(2);
    expect(
      await outbox.countDocuments({
        'envelope.pattern': 'approval.update_participants',
      }),
    ).toBe(2);
  });

  it('persists operationKey receipts across all saga commands and replays the original result even concurrently or after expiry', async () => {
    const receipts = connection.db!.collection('resource_command_receipts');
    const indexes = await receipts.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'resource_command_receipts_created_at',
          key: { createdAt: 1 },
        }),
      ]),
    );
    expect(
      getEntityDefinition(ResourceCommandReceiptPersistenceEntity).schema.indexes(),
    ).toEqual(
      expect.arrayContaining([
        [
          { createdAt: 1 },
          expect.objectContaining({
            name: 'resource_command_receipts_created_at',
          }),
        ],
      ]),
    );

    const { projectId, oldManagerId, newManagerId } = await seed();
    const taskId = await seedTask(projectId, oldManagerId);
    const workflowId = randomUUID();
    const expiredChangeKey = `${workflowId}:expired_change`;
    const changeKey = `${workflowId}:change_managers:${projectId}`;
    const reassignKey = `${workflowId}:reassign_tasks`;
    const restoreKey = `${workflowId}:reassign_tasks:compensate`;

    const expiredChange = {
      ...envelope('resource.change_project_manager', {
        projectId,
        newManagerId,
        expectedCurrentManagerId: oldManagerId,
        operationKey: expiredChangeKey,
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
      correlationId: workflowId,
    };
    await send(expiredChange);
    expect(await result(expiredChange)).toMatchObject({
      correlationId: workflowId,
      causationId: expiredChange.causationId,
      data: { ok: false, error: { code: 'EXPIRED' } },
    });
    expect(
      await receipts.findOne({ _id: expiredChangeKey as never }),
    ).toMatchObject({
      operationKey: expiredChangeKey,
      command: 'resource.change_project_manager',
      resultPayload: { ok: false, error: { code: 'EXPIRED' } },
    });
    const replayedAfterExpiry = {
      ...envelope('resource.change_project_manager', {
        projectId,
        newManagerId,
        expectedCurrentManagerId: oldManagerId,
        operationKey: expiredChangeKey,
      }),
      correlationId: workflowId,
    };
    await send(replayedAfterExpiry);
    expect(await result(replayedAfterExpiry)).toMatchObject({
      correlationId: workflowId,
      causationId: replayedAfterExpiry.causationId,
      data: { ok: false, error: { code: 'EXPIRED' } },
    });
    expect(await projects.find(projectId)).toMatchObject({
      managerId: oldManagerId,
      version: 1,
    });

    async function verifyReplay(
      pattern: string,
      data: Record<string, unknown>,
      operationKey: string,
      expectedData: Record<string, unknown>,
    ) {
      const attempt1 = {
        ...envelope(pattern, { ...data, operationKey }),
        correlationId: workflowId,
      };
      const attempt2 = {
        ...envelope(pattern, { ...data, operationKey }),
        correlationId: workflowId,
      };
      await Promise.all([send(attempt1), send(attempt2)]);
      const [first, second] = await Promise.all([
        result(attempt1),
        result(attempt2),
      ]);
      const lateExpired = {
        ...envelope(pattern, {
          ...data,
          operationKey,
          expiresAt: new Date(Date.now() - 60_000).toISOString(),
        }),
        correlationId: workflowId,
      };
      await send(lateExpired);
      const third = await result(lateExpired);
      for (const [attempt, event] of [
        [attempt1, first],
        [attempt2, second],
        [lateExpired, third],
      ] as const) {
        expect(event.correlationId).toBe(workflowId);
        expect(event.causationId).toBe(attempt.causationId);
        expect(event.data).toEqual(expectedData);
      }
      const receipt = await receipts.findOne({ _id: operationKey as never });
      expect(receipt).toMatchObject({
        operationKey,
        command: pattern,
        resultPayload: expectedData,
      });
      expect(receipt?.createdAt).toBeInstanceOf(Date);
      expect(
        await receipts.countDocuments({ _id: operationKey as never }),
      ).toBe(1);
    }

    await verifyReplay(
      'resource.change_project_manager',
      {
        projectId,
        newManagerId,
        expectedCurrentManagerId: oldManagerId,
      },
      changeKey,
      {
        projectId,
        ok: true,
        alreadyDone: false,
        previousManagerId: oldManagerId,
      },
    );
    expect(
      await outbox.countDocuments({ routingKey: 'project.manager_changed' }),
    ).toBe(1);

    await verifyReplay(
      'resource.reassign_user_tasks_to_managers',
      { userId: oldManagerId },
      reassignKey,
      {
        userId: oldManagerId,
        ok: true,
        reassignedCount: 1,
        assignments: [
          {
            taskId,
            previousAssigneeId: oldManagerId,
            newAssigneeId: newManagerId,
          },
        ],
      },
    );
    expect(await outbox.countDocuments({ routingKey: 'task.assigned' })).toBe(
      1,
    );

    await verifyReplay(
      'resource.restore_task_assignees',
      {
        assignments: [
          {
            taskId,
            previousAssigneeId: oldManagerId,
            newAssigneeId: newManagerId,
          },
        ],
      },
      restoreKey,
      {
        ok: true,
        restored: [taskId],
        skipped: [],
      },
    );
    expect(await outbox.countDocuments({ routingKey: 'task.assigned' })).toBe(
      2,
    );
    expect(await tasks.find(taskId)).toMatchObject({
      assigneeId: oldManagerId,
      version: 3,
    });
  });

  it('rejects unauthenticated and unauthorized direct TCP calls to resource.users.managedProjects', async () => {
    const { projectId, oldManagerId, newManagerId } = await seed();
    await expect(
      firstValueFrom(
        tcpClient!.send('resource.users.managedProjects', {
          userId: oldManagerId,
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });

    for (const permissions of [
      [],
      ['projects:read-all', 'projects:manage-all'],
    ]) {
      await expect(
        firstValueFrom(
          tcpClient!.send('resource.users.managedProjects', {
            userId: oldManagerId,
            user: rpcUser(permissions),
          }),
        ),
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    }

    await expect(
      firstValueFrom(
        tcpClient!.send('resource.users.managedProjects', {
          userId: oldManagerId,
          user: rpcUser(['workflows:manage']),
        }),
      ),
    ).resolves.toEqual({
      items: [
        {
          projectId,
          key: 'WF2',
          name: 'Resource commands',
          members: [
            { userId: newManagerId, name: 'New Manager', active: true },
          ],
        },
      ],
    });
  });

  it.each(['change', 'reassign'] as const)(
    'aborts and rolls back an in-flight %s transaction when an EXPIRED receipt commits first',
    async (kind) => {
      const { projectId, oldManagerId, newManagerId } = await seed();
      let taskId: string | undefined;
      if (kind === 'reassign') {
        const change = envelope('resource.change_project_manager', {
          projectId,
          newManagerId,
          expectedCurrentManagerId: oldManagerId,
        });
        await send(change);
        await result(change);
        taskId = await seedTask(projectId, oldManagerId);
      }

      const operationKey = randomUUID();
      const receiptsRepo = app!.get(ResourceCommandReceipts);
      const originalCreate = receiptsRepo.create.bind(receiptsRepo);
      let reached!: () => void;
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held = false;
      const spy = jest
        .spyOn(receiptsRepo, 'create')
        .mockImplementation(async (receipt) => {
          if (
            !held &&
            receipt.operationKey === operationKey &&
            receipt.resultPayload.ok === true
          ) {
            held = true;
            reached();
            await gate;
          }
          return originalCreate(receipt);
        });

      try {
        const inFlight =
          kind === 'change'
            ? envelope('resource.change_project_manager', {
                projectId,
                newManagerId,
                expectedCurrentManagerId: oldManagerId,
                operationKey,
              })
            : envelope('resource.reassign_user_tasks_to_managers', {
                userId: oldManagerId,
                operationKey,
              });
        await send(inFlight);
        await ready;

        const expired = {
          ...envelope(inFlight.pattern, {
            ...inFlight.data,
            expiresAt: new Date(Date.now() - 1000).toISOString(),
          }),
          correlationId: inFlight.correlationId,
        };
        await send(expired);
        expect(await result(expired)).toMatchObject({
          correlationId: inFlight.correlationId,
          causationId: expired.causationId,
          data: { ok: false, error: { code: 'EXPIRED' } },
        });
        expect(
          await connection
            .db!.collection('resource_command_receipts')
            .findOne({ _id: operationKey as never }),
        ).toMatchObject({
          operationKey,
          resultPayload: { ok: false, error: { code: 'EXPIRED' } },
        });

        release();
        expect(await result(inFlight)).toMatchObject({
          correlationId: inFlight.correlationId,
          causationId: inFlight.causationId,
          data: { ok: false, error: { code: 'EXPIRED' } },
        });

        const replay = {
          ...envelope(inFlight.pattern, {
            ...inFlight.data,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
          correlationId: inFlight.correlationId,
        };
        await send(replay);
        expect(await result(replay)).toMatchObject({
          correlationId: inFlight.correlationId,
          causationId: replay.causationId,
          data: { ok: false, error: { code: 'EXPIRED' } },
        });

        if (kind === 'change') {
          expect(await projects.find(projectId)).toMatchObject({
            managerId: oldManagerId,
            version: 1,
          });
          expect(
            await outbox.countDocuments({
              routingKey: 'project.manager_changed',
            }),
          ).toBe(0);
          expect(
            await outbox.countDocuments({
              'envelope.pattern': 'approval.update_participants',
            }),
          ).toBe(0);
        } else {
          expect(await tasks.find(taskId!)).toMatchObject({
            assigneeId: oldManagerId,
            version: 1,
          });
          expect(
            await outbox.countDocuments({ routingKey: 'task.assigned' }),
          ).toBe(0);
        }
      } finally {
        release();
        spy.mockRestore();
      }
    },
  );
});
