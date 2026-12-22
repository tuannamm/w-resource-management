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
import { CommandBus, EventBus } from '@nestjs/cqrs';
import * as amqp from 'amqplib';
import type { Collection, Connection } from 'mongoose';
import { RequestContext } from '@lib-infrastructure/core';
import {
  UnitOfWork,
  getDatabaseConnectionToken,
} from '@lib-infrastructure/database';
import {
  INBOX_COLLECTION,
  OUTBOX_COLLECTION,
  type CommandEnvelope,
  type EventEnvelope,
} from '@lib-infrastructure/events';
import {
  COMMAND_HEADER,
  COMMAND_VERSION_HEADER,
  startRabbitMQ,
} from '@lib-infrastructure/rabbitmq';
import { allowNonSeniorManagerChecker } from '../src/application/ports/authorization.ports';
import { AppModule } from '../src/app.module';
import { ApplyApprovalDecisionHandler } from '../src/application/commands/apply-approval-decision.handler';
import {
  CreateProjectCommand,
  SetProjectManagerCommand,
} from '../src/application/commands/project.commands';
import {
  ChangeTaskStatusCommand,
  CreateTaskCommand,
  UpdateTaskCommand,
} from '../src/application/commands/task.commands';
import { ScanDueSoonTasksHandler } from '../src/application/commands/scan-due-soon-tasks.handler';
import type { DueSoonTaskReader } from '../src/application/ports/due-reminder.ports';
import type {
  ProjectRepository,
  TaskRepository,
} from '../src/application/ports/resource.ports';
import { PROJECT_REPOSITORY, TASK_REPOSITORY } from '../src/bootstrap/tokens';
import { taskDueSoonEvent } from '../src/infrastructure/events';
import {
  MongoDueSoonTaskReader,
  MongoTaskDueReminderStore,
} from '../src/infrastructure/persistence/mongoose/task-due-reminder.repository';
import { SCAN_DUE_SOON_TASKS_COMMAND } from '../src/presentation/commands/task-commands.controller';
import { createResourceTestIndexes } from './index-specs';
import { PROJECT_TYPE_ID, TASK_TYPE_ID, seedTypes } from './helpers/types';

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

describe('w-resource-management task.scan_due_soon integration (real Mongo rs0 + RabbitMQ)', () => {
  const savedEnv = { ...process.env };
  const suffix = randomUUID().slice(0, 8);
  const exchange = `pm.events.due.${suffix}`;
  const queue = `w-resource-management.due.${suffix}`;
  const dlx = `${queue}.dlx`;
  const dlq = `${queue}.dlq`;
  const observerQueue = `due-observer.${suffix}`;

  let registryServer: HttpServer | undefined;
  let app: INestApplication | undefined;
  let amqpConn: amqp.ChannelModel | undefined;
  let amqpChannel: amqp.Channel | undefined;
  let connection: Connection;
  let commandBus: CommandBus;
  let eventBus: EventBus;
  let uow: UnitOfWork;
  let outbox: Collection;
  let inbox: Collection;
  let reminders: Collection;

  function buildScanEnvelope(
    overrides: Partial<CommandEnvelope<Record<string, unknown>>> & {
      data?: Record<string, unknown>;
    } = {},
  ): CommandEnvelope<Record<string, unknown>> {
    const scheduledAt =
      (overrides.data?.scheduledAt as string | undefined) ??
      '2026-12-14T17:30:00.000Z';
    const runId =
      (overrides.data?.runId as string | undefined) ??
      `task-due-soon:${scheduledAt}`;
    return {
      id: overrides.id ?? randomUUID(),
      pattern: SCAN_DUE_SOON_TASKS_COMMAND,
      version: overrides.version ?? 1,
      source: overrides.source ?? 'w-job-scheduler',
      target: overrides.target ?? 'w-resource-management',
      occurredAt: overrides.occurredAt ?? new Date().toISOString(),
      correlationId: overrides.correlationId ?? runId,
      actor: overrides.actor ?? { type: 'system', id: 'w-job-scheduler' },
      data: {
        runId,
        scheduledAt,
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3, 2, 1],
        ...overrides.data,
      },
    };
  }

  function sendScanCommand(
    envelope: CommandEnvelope<Record<string, unknown>>,
  ): void {
    const body = Buffer.from(
      JSON.stringify({
        pattern: SCAN_DUE_SOON_TASKS_COMMAND,
        data: envelope,
      }),
      'utf8',
    );
    amqpChannel!.publish('', queue, body, {
      persistent: true,
      contentType: 'application/json',
      headers: {
        [COMMAND_HEADER]: 1,
        [COMMAND_VERSION_HEADER]: envelope.version,
      },
    });
  }

  async function collectObserved(
    expectedCount: number,
  ): Promise<EventEnvelope<Record<string, unknown>>[]> {
    const items: EventEnvelope<Record<string, unknown>>[] = [];
    await until(async () => {
      for (;;) {
        const msg = await amqpChannel!.get(observerQueue, { noAck: true });
        if (!msg) break;
        const parsed = JSON.parse(msg.content.toString('utf8')) as {
          pattern: string;
          data: EventEnvelope<Record<string, unknown>>;
        };
        if (parsed.pattern === 'task.due_soon') {
          items.push(parsed.data);
        }
      }
      return items.length >= expectedCount;
    });
    return items;
  }

  async function drainObserver(): Promise<void> {
    while (await amqpChannel!.get(observerQueue, { noAck: true })) {
      // drain
    }
  }

  async function queueCount(name: string): Promise<number> {
    const info = await amqpChannel!.checkQueue(name);
    return info.messageCount;
  }

  beforeAll(async () => {
    const mongoUri = new URL(requireTestEnv('W1_MONGO_URI'));
    mongoUri.pathname = `/rm_due_soon_${suffix}`;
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
    await amqpChannel.bindQueue(observerQueue, exchange, 'task.due_soon');

    app = await NestFactory.create(
      AppModule.forRoot({
        relay: { intervalMs: 50 },
        authorizationChecker: allowNonSeniorManagerChecker,
      }),
      { logger: false, abortOnError: false },
    );
    await app.init();

    connection = app.get(getDatabaseConnectionToken());
    await createResourceTestIndexes(connection);
    await seedTypes(connection);

    await startRabbitMQ(app);
    await app.startAllMicroservices();

    commandBus = app.get(CommandBus);
    eventBus = app.get(EventBus);
    uow = app.get(UnitOfWork);
    outbox = connection.db!.collection(OUTBOX_COLLECTION);
    inbox = connection.db!.collection(INBOX_COLLECTION);
    reminders = connection.db!.collection('task_due_reminders');
  }, 60_000);

  afterAll(async () => {
    try {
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
      'task_counters',
      'task_due_reminders',
      OUTBOX_COLLECTION,
      INBOX_COLLECTION,
    ]) {
      await connection.db!.collection(name).deleteMany({});
    }
    await drainObserver();
  });

  it('scans eligible tasks by timezone date, emits task.due_soon v1 once, dedupes duplicate deliveries and re-reminds on dueDate change', async () => {
    const pmId = randomUUID();
    const assigneeId = randomUUID();
    const pm = { userId: pmId, permissions: new Set<string>() };
    const now = new Date();

    const activeProject = await commandBus.execute(
      new CreateProjectCommand(pm, {
        typeId: PROJECT_TYPE_ID,
        key: 'PRJ',
        name: 'Alpha Project',
        managerId: pmId,
      }),
    );
    await connection.db!.collection('projects').updateOne(
      { _id: activeProject.id as never },
      {
        $push: {
          members: {
            userId: assigneeId,
            addedBy: pmId,
            addedAt: now,
          },
        } as never,
      },
    );

    const submittedProjectId = randomUUID();
    const completedProjectId = randomUUID();
    const archivedProjectId = randomUUID();
    const deletedProjectId = randomUUID();
    await connection.db!.collection('projects').insertMany([
      {
        _id: submittedProjectId as never,
        key: 'SUB',
        name: 'Submitted Project',
        status: 'submitted',
        managerId: pmId,
        managerAssignedBy: pmId,
        managerAssignedAt: now,
        members: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
      {
        _id: completedProjectId as never,
        key: 'CMP',
        name: 'Completed Project',
        status: 'completed',
        managerId: pmId,
        managerAssignedBy: pmId,
        managerAssignedAt: now,
        members: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
      {
        _id: archivedProjectId as never,
        key: 'ARC',
        name: 'Archived Project',
        status: 'archived',
        managerId: pmId,
        managerAssignedBy: pmId,
        managerAssignedAt: now,
        members: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
      {
        _id: deletedProjectId as never,
        key: 'DEL',
        name: 'Deleted Project',
        status: 'active',
        managerId: pmId,
        managerAssignedBy: pmId,
        managerAssignedAt: now,
        members: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: now,
      },
    ]);

    // 2026-12-14T17:30:00.000Z in Asia/Ho_Chi_Minh = 2026-12-15 -> targets 2026-12-18 (3), 2026-12-17 (2), 2026-12-16 (1)
    const t3 = await commandBus.execute(
      new CreateTaskCommand(pm, activeProject.id, {
        typeId: TASK_TYPE_ID,
        title: 'Assigned +3 task',
        assigneeId,
        dueDate: '2026-12-18',
      }),
    );
    const t2Unassigned = await commandBus.execute(
      new CreateTaskCommand(pm, activeProject.id, {
        typeId: TASK_TYPE_ID,
        title: 'Unassigned +2 task',
        dueDate: '2026-12-17',
      }),
    );
    const t1PmAssignee = await commandBus.execute(
      new CreateTaskCommand(pm, activeProject.id, {
        typeId: TASK_TYPE_ID,
        title: 'PM is assignee +1',
        assigneeId: pmId,
        dueDate: '2026-12-16',
      }),
    );
    // Non-eligible tasks in active project
    await commandBus.execute(
      new CreateTaskCommand(pm, activeProject.id, {
        typeId: TASK_TYPE_ID,
        title: 'Due today excluded',
        dueDate: '2026-12-15',
      }),
    );
    const t4Plus = await commandBus.execute(
      new CreateTaskCommand(pm, activeProject.id, {
        typeId: TASK_TYPE_ID,
        title: 'Due +4 excluded',
        dueDate: '2026-12-19',
      }),
    );
    await commandBus.execute(
      new CreateTaskCommand(pm, activeProject.id, {
        typeId: TASK_TYPE_ID,
        title: 'No dueDate excluded',
      }),
    );

    const submittedTaskId = randomUUID();
    await connection.db!.collection('tasks').insertMany([
      {
        _id: submittedTaskId as never,
        projectId: submittedProjectId,
        number: 1,
        title: 'Submitted project +2 task',
        status: 'in_progress',
        priority: 'medium',
        assigneeId: null,
        reporterId: pmId,
        dueDate: '2026-12-17',
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
      {
        _id: randomUUID() as never,
        projectId: activeProject.id,
        number: 90,
        title: 'Done task excluded',
        status: 'done',
        priority: 'medium',
        assigneeId,
        reporterId: pmId,
        dueDate: '2026-12-16',
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
      {
        _id: randomUUID() as never,
        projectId: activeProject.id,
        number: 91,
        title: 'Deleted task excluded',
        status: 'todo',
        priority: 'medium',
        assigneeId,
        reporterId: pmId,
        dueDate: '2026-12-16',
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: now,
      },
      {
        _id: randomUUID() as never,
        projectId: completedProjectId,
        number: 1,
        title: 'Completed project task excluded',
        status: 'todo',
        priority: 'medium',
        assigneeId,
        reporterId: pmId,
        dueDate: '2026-12-16',
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
      {
        _id: randomUUID() as never,
        projectId: archivedProjectId,
        number: 1,
        title: 'Archived project task excluded',
        status: 'todo',
        priority: 'medium',
        assigneeId,
        reporterId: pmId,
        dueDate: '2026-12-16',
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
      {
        _id: randomUUID() as never,
        projectId: deletedProjectId,
        number: 1,
        title: 'Deleted project task excluded',
        status: 'todo',
        priority: 'medium',
        assigneeId,
        reporterId: pmId,
        dueDate: '2026-12-16',
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      },
    ]);

    const firstEnvelope = buildScanEnvelope({
      data: {
        runId: 'task-due-soon:2026-12-14T17:30:00.000Z',
        scheduledAt: '2026-12-14T17:30:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3, 2, 1],
      },
    });
    sendScanCommand(firstEnvelope);

    await until(async () =>
      inbox.findOne({ _id: `w-resource-management:${firstEnvelope.id}` as never }),
    );
    const firstEvents = await collectObserved(4);

    expect(firstEvents).toHaveLength(4);
    for (const evt of firstEvents) {
      expect(evt).toMatchObject({
        type: 'task',
        action: 'due_soon',
        version: 1,
        source: 'w-resource-management',
        correlationId: firstEnvelope.correlationId,
        causationId: firstEnvelope.id,
        actor: { type: 'system', id: 'w-job-scheduler' },
      });
      expect(evt).not.toHaveProperty('activity');
    }

    const byTaskId = new Map(
      firstEvents.map((evt) => [evt.data.taskId as string, evt.data]),
    );
    expect(byTaskId.get(t3.id)).toEqual({
      taskId: t3.id,
      taskKey: t3.key,
      title: 'Assigned +3 task',
      projectId: activeProject.id,
      projectName: 'Alpha Project',
      dueDate: '2026-12-18',
      daysLeft: 3,
      assigneeId,
      managerId: pmId,
    });
    expect(byTaskId.get(t2Unassigned.id)).toEqual({
      taskId: t2Unassigned.id,
      taskKey: t2Unassigned.key,
      title: 'Unassigned +2 task',
      projectId: activeProject.id,
      projectName: 'Alpha Project',
      dueDate: '2026-12-17',
      daysLeft: 2,
      assigneeId: null,
      managerId: pmId,
    });
    expect(byTaskId.get(t1PmAssignee.id)).toEqual({
      taskId: t1PmAssignee.id,
      taskKey: t1PmAssignee.key,
      title: 'PM is assignee +1',
      projectId: activeProject.id,
      projectName: 'Alpha Project',
      dueDate: '2026-12-16',
      daysLeft: 1,
      assigneeId: pmId,
      managerId: pmId,
    });
    expect(byTaskId.get(submittedTaskId)).toEqual({
      taskId: submittedTaskId,
      taskKey: 'SUB-1',
      title: 'Submitted project +2 task',
      projectId: submittedProjectId,
      projectName: 'Submitted Project',
      dueDate: '2026-12-17',
      daysLeft: 2,
      assigneeId: null,
      managerId: pmId,
    });
    expect(await reminders.countDocuments({})).toBe(4);
    expect(
      await outbox.countDocuments({ routingKey: 'task.due_soon' }),
    ).toBe(4);

    // Verify unique index on (taskId, dueDate, daysLeft) exists and rejects direct duplicate insert
    const reminderIndexes = await reminders.indexes();
    expect(
      reminderIndexes.some(
        (idx) =>
          idx.unique === true &&
          idx.key.taskId === 1 &&
          idx.key.dueDate === 1 &&
          idx.key.daysLeft === 1,
      ),
    ).toBe(true);

    // 1) Duplicate command delivery (same envelope.id): inbox dedupes, no new outbox or AMQP events
    sendScanCommand(firstEnvelope);
    await delay(250);
    expect(
      await outbox.countDocuments({ routingKey: 'task.due_soon' }),
    ).toBe(4);
    expect(await reminders.countDocuments({})).toBe(4);
    expect(await amqpChannel!.get(observerQueue, { noAck: true })).toBe(false);

    // 2) Second command with NEW id for the same day: handler runs, task_due_reminders dedupes
    const secondEnvelope = buildScanEnvelope({
      data: {
        runId: 'task-due-soon:2026-12-14T17:30:00.000Z:retry',
        scheduledAt: '2026-12-14T17:30:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3, 2, 1],
      },
    });
    sendScanCommand(secondEnvelope);
    await until(async () =>
      inbox.findOne({ _id: `w-resource-management:${secondEnvelope.id}` as never }),
    );
    await delay(200);
    expect(
      await outbox.countDocuments({ routingKey: 'task.due_soon' }),
    ).toBe(4);
    expect(await reminders.countDocuments({})).toBe(4);
    expect(await amqpChannel!.get(observerQueue, { noAck: true })).toBe(false);

    // 3) Advance to next day (2026-12-16) AND change t2Unassigned's dueDate from 2026-12-17 to 2026-12-19
    await commandBus.execute(
      new UpdateTaskCommand(pm, t2Unassigned.id, {
        dueDate: '2026-12-19',
      }),
    );

    const nextDayEnvelope = buildScanEnvelope({
      data: {
        runId: 'task-due-soon:2026-12-15T17:30:00.000Z',
        scheduledAt: '2026-12-15T17:30:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3, 2, 1],
      },
    });
    sendScanCommand(nextDayEnvelope);
    await until(async () =>
      inbox.findOne({ _id: `w-resource-management:${nextDayEnvelope.id}` as never }),
    );
    // Expect 4 new reminders on 2026-12-16:
    // - t2Unassigned (dueDate moved to 2026-12-19 => daysLeft 3)
    // - t4Plus (originally +4, now due in 3 days => daysLeft 3)
    // - t3 (dueDate 2026-12-18 => daysLeft 2)
    // - submittedTaskId (dueDate 2026-12-17 => daysLeft 1)
    const nextDayEvents = await collectObserved(4);
    expect(
      nextDayEvents
        .map((evt) => ({
          taskId: evt.data.taskId,
          dueDate: evt.data.dueDate,
          daysLeft: evt.data.daysLeft,
        }))
        .sort((a, b) => String(a.taskId).localeCompare(String(b.taskId))),
    ).toEqual(
      [
        { taskId: t2Unassigned.id, dueDate: '2026-12-19', daysLeft: 3 },
        { taskId: t4Plus.id, dueDate: '2026-12-19', daysLeft: 3 },
        { taskId: t3.id, dueDate: '2026-12-18', daysLeft: 2 },
        { taskId: submittedTaskId, dueDate: '2026-12-17', daysLeft: 1 },
      ].sort((a, b) => String(a.taskId).localeCompare(String(b.taskId))),
    );
    expect(await reminders.countDocuments({})).toBe(8);
    expect(
      await outbox.countDocuments({ routingKey: 'task.due_soon' }),
    ).toBe(8);
    expect(await queueCount(dlq)).toBe(0);
  });

  it('rolls back task_due_reminders and event_outbox together on failure and processes bounded batches until done', async () => {
    const pmId = randomUUID();
    const now = new Date();
    const projectId = randomUUID();
    await connection.db!.collection('projects').insertOne({
      _id: projectId as never,
      key: 'BAT',
      name: 'Batch Project',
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

    const taskIds = Array.from({ length: 5 }, (_, index) =>
      `task-${String(index + 1).padStart(2, '0')}-${randomUUID()}`,
    );
    await connection.db!.collection('tasks').insertMany(
      taskIds.map((taskId, index) => ({
        _id: taskId as never,
        projectId,
        number: index + 1,
        title: `Batch task ${index + 1}`,
        status: 'todo',
        priority: 'medium',
        assigneeId: null,
        reporterId: pmId,
        dueDate: '2026-12-18',
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      })),
    );

    const handler = new ScanDueSoonTasksHandler(
      new MongoDueSoonTaskReader(connection, uow),
      new MongoTaskDueReminderStore(connection, uow),
      { publish: (data) => eventBus.publish(taskDueSoonEvent(data)) },
      uow,
      { now: () => now.toISOString() },
      { next: () => randomUUID() },
      2,
    );

    // 1) Rollback test: abort before commit leaves 0 reminders and 0 outbox rows
    await expect(
      uow.run(async () => {
        await handler.execute({
          runId: 'rollback-run',
          scheduledAt: '2026-12-15T01:00:00.000Z',
          timezone: 'Asia/Ho_Chi_Minh',
          daysBefore: [3],
        });
        uow.beforeCommit(() => {
          throw new Error('abort-scan');
        });
      }),
    ).rejects.toThrow('abort-scan');
    expect(await reminders.countDocuments({})).toBe(0);
    expect(
      await outbox.countDocuments({ routingKey: 'task.due_soon' }),
    ).toBe(0);

    // 2) Bounded batch scan with batchSize=2 over 5 tasks
    const result = await handler.execute({
      runId: 'batch-run',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3],
    });
    expect(result).toEqual({
      scanned: 5,
      reminded: 5,
      skippedDuplicates: 0,
      batches: 3,
    });
    expect(await reminders.countDocuments({})).toBe(5);
    expect(
      await outbox.countDocuments({ routingKey: 'task.due_soon' }),
    ).toBe(5);
  });

  it('routes invalid task.scan_due_soon payload to DLQ without breaking later valid scans', async () => {
    const invalidEnvelope = buildScanEnvelope({
      data: {
        runId: 'bad-run',
        scheduledAt: '2026-12-15T01:00:00.000Z',
        timezone: 'Invalid/Zone',
      },
    });
    sendScanCommand(invalidEnvelope);

    await until(async () => (await queueCount(dlq)) === 1);
    const dead = await amqpChannel!.get(dlq, { noAck: true });
    expect(dead).toBeTruthy();

    const validEnvelope = buildScanEnvelope();
    sendScanCommand(validEnvelope);
    await until(async () =>
      inbox.findOne({ _id: `w-resource-management:${validEnvelope.id}` as never }),
    );
    expect(await queueCount(dlq)).toBe(0);
  });

  it('commits earlier batches in independent transactions when a later batch fails, then redelivery completes missing reminders with zero duplicates', async () => {
    const pmId = randomUUID();
    const assigneeId = randomUUID();
    const now = new Date();
    const projectId = randomUUID();
    await connection.db!.collection('projects').insertOne({
      _id: projectId as never,
      key: 'PART',
      name: 'Partial Batch Project',
      status: 'active',
      managerId: pmId,
      managerAssignedBy: pmId,
      managerAssignedAt: now,
      members: [{ userId: assigneeId, addedBy: pmId, addedAt: now }],
      createdBy: pmId,
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    });

    const taskIds = Array.from({ length: 105 }, (_, index) =>
      `task-${String(index + 1).padStart(3, '0')}-${randomUUID()}`,
    );
    await connection.db!.collection('tasks').insertMany(
      taskIds.map((taskId, index) => ({
        _id: taskId as never,
        projectId,
        number: index + 1,
        title: `Partial task ${index + 1}`,
        status: 'todo',
        priority: 'medium',
        assigneeId,
        reporterId: pmId,
        dueDate: '2026-12-18',
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      })),
    );

    const scanEnvelope = buildScanEnvelope({
      data: {
        runId: 'task-due-soon:partial-recovery',
        scheduledAt: '2026-12-15T01:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3],
      },
    });

    let publishCalls = 0;
    let injectedFailure = false;
    const originalPublish = eventBus.publish.bind(eventBus);
    const publishSpy = jest
      .spyOn(eventBus, 'publish')
      .mockImplementation((event: unknown) => {
        publishCalls += 1;
        if (!injectedFailure && publishCalls === 102) {
          injectedFailure = true;
          throw new Error('simulated-batch-2-failure');
        }
        return originalPublish(event as never);
      });
    const scanHandler = app!.get(ScanDueSoonTasksHandler);
    let executeSpy: jest.SpyInstance | undefined;

    try {
      sendScanCommand(scanEnvelope);

      await until(async () => (await queueCount(dlq)) === 1);
      const dead = await amqpChannel!.get(dlq, { noAck: true });
      expect(dead).toBeTruthy();
      expect(injectedFailure).toBe(true);

      // Batch 1 (100 tasks) committed in its own transaction; batch 2 rolled back; inbox not marked processed
      expect(await reminders.countDocuments({})).toBe(100);
      expect(
        await outbox.countDocuments({ routingKey: 'task.due_soon' }),
      ).toBe(100);
      expect(
        await inbox.findOne({
          _id: `w-resource-management:${scanEnvelope.id}` as never,
        }),
      ).toBeNull();

      const firstBatchObserved = await collectObserved(100);
      expect(firstBatchObserved).toHaveLength(100);
      expect(
        new Set(firstBatchObserved.map((evt) => evt.data.taskId as string))
          .size,
      ).toBe(100);

      // Redeliver exact same command: batch 1 skipped via task_due_reminders unique key, batch 2 completes 5 remaining
      sendScanCommand(scanEnvelope);
      await until(async () =>
        inbox.findOne({
          _id: `w-resource-management:${scanEnvelope.id}` as never,
        }),
      );

      const secondBatchObserved = await collectObserved(5);
      await delay(200);
      expect(await amqpChannel!.get(observerQueue, { noAck: true })).toBe(
        false,
      );

      expect(await reminders.countDocuments({})).toBe(105);
      expect(
        await outbox.countDocuments({ routingKey: 'task.due_soon' }),
      ).toBe(105);
      const allObserved = [...firstBatchObserved, ...secondBatchObserved];
      expect(allObserved).toHaveLength(105);
      expect(
        new Set(allObserved.map((evt) => evt.data.taskId as string)),
      ).toEqual(new Set(taskIds));
      expect(await queueCount(dlq)).toBe(0);

      // Redelivering a 3rd time after completion hits event_inbox dedupe without running handler
      executeSpy = jest.spyOn(scanHandler, 'execute');
      sendScanCommand(scanEnvelope);
      await until(async () => (await queueCount(queue)) === 0);
      await delay(200);
      expect(executeSpy).not.toHaveBeenCalled();
      expect(await reminders.countDocuments({})).toBe(105);
      expect(
        await outbox.countDocuments({ routingKey: 'task.due_soon' }),
      ).toBe(105);
      expect(await amqpChannel!.get(observerQueue, { noAck: true })).toBe(
        false,
      );
    } finally {
      executeSpy?.mockRestore();
      publishSpy.mockRestore();
    }
  });

  function wrapReaderBarrier() {
    const base = new MongoDueSoonTaskReader(connection, uow);
    let signalReached!: () => void;
    let releaseBarrier!: () => void;
    const reached = new Promise<void>((resolve) => {
      signalReached = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    let taskReadAttempts = 0;
    let projectReadAttempts = 0;

    const reader: DueSoonTaskReader = {
      findDueBatch: (dueDate, limit, afterTaskId) =>
        base.findDueBatch(dueDate, limit, afterTaskId),
      findTasksByIds: async (taskIds) => {
        taskReadAttempts += 1;
        return base.findTasksByIds(taskIds);
      },
      findProjectsByIds: async (projectIds) => {
        const result = await base.findProjectsByIds(projectIds);
        projectReadAttempts += 1;
        if (projectReadAttempts === 1) {
          signalReached();
          await gate;
        }
        return result;
      },
      lockTaskForReminder: (task, remindedAt) =>
        base.lockTaskForReminder(task, remindedAt),
      lockProjectForReminder: (project) =>
        base.lockProjectForReminder(project),
    };

    return {
      reader,
      reached,
      release: releaseBarrier,
      taskReadAttempts: () => taskReadAttempts,
    };
  }

  function makeScanHandler(reader: DueSoonTaskReader) {
    return new ScanDueSoonTasksHandler(
      reader,
      new MongoTaskDueReminderStore(connection, uow),
      { publish: (data) => eventBus.publish(taskDueSoonEvent(data)) },
      uow,
      { now: () => new Date().toISOString() },
      { next: () => randomUUID() },
    );
  }

  it('retries and skips reminder when task is completed concurrently inside batch transaction', async () => {
    const pmId = randomUUID();
    const pm = { userId: pmId, permissions: new Set<string>() };
    const project = await commandBus.execute(
      new CreateProjectCommand(pm, {
        typeId: PROJECT_TYPE_ID,
        key: 'RCMP',
        name: 'Complete Race Project',
        managerId: pmId,
      }),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(pm, project.id, {
        typeId: TASK_TYPE_ID,
        title: 'Task completed during scan',
        assigneeId: pmId,
        dueDate: '2026-12-18',
      }),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(pm, task.id, 'in_progress'),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(pm, task.id, 'in_review'),
    );

    const barrier = wrapReaderBarrier();
    const handler = makeScanHandler(barrier.reader);
    const decisionHandler = app!.get(ApplyApprovalDecisionHandler);

    const pendingScan = handler.execute({
      runId: 'race:complete',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3],
    });
    await barrier.reached;

    await RequestContext.run(
      { requestId: randomUUID(), actor: { type: 'user', id: pmId } },
      () =>
        uow.run(() =>
          decisionHandler.execute({
            decision: 'approved',
            requestId: randomUUID(),
            subject: { type: 'task', id: task.id },
            decidedBy: pmId,
            occurredAt: new Date().toISOString(),
          }),
        ),
    );

    barrier.release();
    const result = await pendingScan;

    expect(barrier.taskReadAttempts()).toBeGreaterThanOrEqual(2);
    expect(result.reminded).toBe(0);
    expect(await reminders.countDocuments({})).toBe(0);
    expect(
      await outbox.countDocuments({ routingKey: 'task.due_soon' }),
    ).toBe(0);
    const persisted = await app!
      .get<TaskRepository>(TASK_REPOSITORY)
      .find(task.id);
    expect(persisted).toMatchObject({ status: 'done', version: 4 });
    expect(persisted).not.toHaveProperty('lastDueReminderAt');
    expect(persisted).not.toHaveProperty('dueReminderLockSeq');
  });

  it('retries and skips reminder when task dueDate changes concurrently inside batch transaction', async () => {
    const pmId = randomUUID();
    const pm = { userId: pmId, permissions: new Set<string>() };
    const project = await commandBus.execute(
      new CreateProjectCommand(pm, {
        typeId: PROJECT_TYPE_ID,
        key: 'RDUE',
        name: 'DueDate Race Project',
        managerId: pmId,
      }),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(pm, project.id, {
        typeId: TASK_TYPE_ID,
        title: 'Task dueDate changed during scan',
        assigneeId: pmId,
        dueDate: '2026-12-18',
      }),
    );

    const barrier = wrapReaderBarrier();
    const handler = makeScanHandler(barrier.reader);

    const pendingScan = handler.execute({
      runId: 'race:dueDate',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3],
    });
    await barrier.reached;

    await commandBus.execute(
      new UpdateTaskCommand(pm, task.id, { dueDate: '2026-12-25' }),
    );

    barrier.release();
    const result = await pendingScan;

    expect(barrier.taskReadAttempts()).toBeGreaterThanOrEqual(2);
    expect(result.reminded).toBe(0);
    expect(await reminders.countDocuments({})).toBe(0);
    expect(
      await outbox.countDocuments({ routingKey: 'task.due_soon' }),
    ).toBe(0);
    const persisted = await app!
      .get<TaskRepository>(TASK_REPOSITORY)
      .find(task.id);
    expect(persisted).toMatchObject({ dueDate: '2026-12-25', version: 2 });
  });

  it('retries and emits fresh managerId when project manager changes concurrently inside batch transaction', async () => {
    const oldPmId = randomUUID();
    const newPmId = randomUUID();
    const oldPm = {
      userId: oldPmId,
      permissions: new Set(['projects:manage-all']),
    };
    const project = await commandBus.execute(
      new CreateProjectCommand(oldPm, {
        typeId: PROJECT_TYPE_ID,
        key: 'RMGR',
        name: 'Manager Race Project',
        managerId: oldPmId,
      }),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(oldPm, project.id, {
        typeId: TASK_TYPE_ID,
        title: 'Task manager changed during scan',
        dueDate: '2026-12-18',
      }),
    );

    const barrier = wrapReaderBarrier();
    const handler = makeScanHandler(barrier.reader);

    const pendingScan = handler.execute({
      runId: 'race:manager',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3],
    });
    await barrier.reached;

    await commandBus.execute(
      new SetProjectManagerCommand(oldPm, project.id, newPmId),
    );

    barrier.release();
    const result = await pendingScan;

    expect(barrier.taskReadAttempts()).toBeGreaterThanOrEqual(2);
    expect(result.reminded).toBe(1);
    expect(await reminders.countDocuments({})).toBe(1);
    const outboxRows = await outbox
      .find({ routingKey: 'task.due_soon' })
      .toArray();
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0].envelope.data).toMatchObject({
      taskId: task.id,
      projectId: project.id,
      managerId: newPmId,
      assigneeId: null,
    });

    const persistedTask = await app!
      .get<TaskRepository>(TASK_REPOSITORY)
      .find(task.id);
    expect(persistedTask).toMatchObject({
      version: 1,
      dueDate: '2026-12-18',
    });
    expect(persistedTask).not.toHaveProperty('lastDueReminderAt');
    expect(persistedTask).not.toHaveProperty('dueReminderLockSeq');

    const persistedProject = await app!
      .get<ProjectRepository>(PROJECT_REPOSITORY)
      .find(project.id);
    expect(persistedProject?.managerId).toBe(newPmId);
    expect(persistedProject).not.toHaveProperty('writeLockSeq');
  });
});
