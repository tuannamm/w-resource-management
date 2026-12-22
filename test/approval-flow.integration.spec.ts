import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { PROJECT_TYPE_ID, TASK_TYPE_ID, seedTypes } from './helpers/types';
import { Project } from '../src/domain/project/project';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommandBus } from '@nestjs/cqrs';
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
  CreateProjectCommand,
  SetProjectManagerCommand,
} from '../src/application/commands/project.commands';
import {
  ChangeTaskStatusCommand,
  CreateTaskCommand,
} from '../src/application/commands/task.commands';
import { SubmitTimesheetCommand } from '../src/application/time-tracking/time-tracking.commands';
import { PROJECT_REPOSITORY, TASK_REPOSITORY } from '../src/bootstrap/tokens';
import type {
  ProjectRepository,
  TaskRepository,
} from '../src/application/ports/resource.ports';
import { TimeTrackingRepository } from '../src/application/time-tracking/ports';
import {
  ProjectSubmissionHandler,
  ProjectReviewEntryHandler,
} from '../src/application/project-review/project-review.handlers';
import { ProjectSettlementHandler } from '../src/application/project-review/project-settlement.handler';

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

describe('w-resource-management approval flow integration (real Mongo rs0 + RabbitMQ)', () => {
  const savedEnv = { ...process.env };
  const suffix = randomUUID().slice(0, 8);
  const exchange = `pm.events.rm1.${suffix}`;
  const queue = `w-resource-management.rm1.${suffix}`;
  const dlx = `${queue}.dlx`;
  const dlq = `${queue}.dlq`;
  const observerQueue = `rm1-observer.${suffix}`;

  let registryServer: HttpServer | undefined;
  let app: INestApplication | undefined;
  let amqpConn: amqp.ChannelModel | undefined;
  let amqpChannel: amqp.Channel | undefined;
  let connection: Connection;
  let commandBus: CommandBus;
  let projects: ProjectRepository;
  let tasks: TaskRepository;
  let timeTracking: TimeTrackingRepository;
  let outbox: Collection;
  let inbox: Collection;

  async function publishDecisionEvent(
    action:
      'created' | 'approved' | 'rejected' | 'changes_requested' | 'withdrawn',
    envelope: EventEnvelope<Record<string, unknown>>,
  ): Promise<void> {
    const routingKey = `approval_request.${action}`;
    if (envelope.type === 'approval_request') {
      envelope = {
        ...envelope,
        version:
          envelope.action === 'changes_requested' ||
          envelope.action === 'withdrawn'
            ? 1
            : 2,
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

  async function nextObserved(
    expectedRoutingKey: string,
  ): Promise<EventEnvelope<Record<string, unknown>>> {
    return until(async () => {
      const msg = await amqpChannel!.get(observerQueue, { noAck: true });
      if (!msg) return null;
      const parsed = JSON.parse(msg.content.toString('utf8')) as {
        pattern: string;
        data: EventEnvelope<Record<string, unknown>>;
      };
      if (parsed.pattern !== expectedRoutingKey) return null;
      return parsed.data;
    });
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
    await amqpChannel.bindQueue(observerQueue, exchange, 'timesheet.*');
    await amqpChannel.bindQueue(observerQueue, exchange, 'task.*');
    await amqpChannel.bindQueue(observerQueue, exchange, 'project.*');

    app = await NestFactory.create(
      AppModule.forRoot({
        relay: { intervalMs: 50 },
        authorizationChecker: allowNonSeniorManagerChecker,
      }),
      { logger: false, abortOnError: false },
    );
    await app.init();
    await startRabbitMQ(app);
    await app.startAllMicroservices();

    connection = app.get(getDatabaseConnectionToken());

    await seedTypes(connection);
    commandBus = app.get(CommandBus);
    projects = app.get(PROJECT_REPOSITORY);
    tasks = app.get(TASK_REPOSITORY);
    timeTracking = app.get(TimeTrackingRepository);
    outbox = connection.db!.collection(OUTBOX_COLLECTION);
    inbox = connection.db!.collection(INBOX_COLLECTION);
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
      'timesheets',
      'time_entries',
      'budget_reservations',
      'users',
      OUTBOX_COLLECTION,
      INBOX_COLLECTION,
    ]) {
      await connection.db!.collection(name).deleteMany({});
    }
    await drainObserver();
  });

  const seedEntry = (projectId: string, userId: string, minutes = 60) =>
    connection.db!.collection('time_entries').insertOne({
      _id: randomUUID() as any,
      userId,
      projectId,
      taskId: randomUUID(),
      workDate: '2026-11-30',
      weekStart: '2026-11-30',
      durationMinutes: minutes,
      billable: false,
      createdBy: userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

  it('project submit, review edits and decisions use transactional outbox and inbox dedupe', async () => {
    const pm = { userId: randomUUID(), permissions: new Set<string>() };
    const sm = {
      userId: randomUUID(),
      permissions: new Set(['approvals:decide']),
    };
    const p = await commandBus.execute(
      new CreateProjectCommand(pm, {
        typeId: PROJECT_TYPE_ID,
        key: 'PSOUTBOX',
        name: 'Project outbox',
        managerId: pm.userId,
        budgetHours: 10,
      }),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(pm, p.id, {
        typeId: TASK_TYPE_ID,
        title: 'Final task',
      }),
    );
    await connection
      .db!.collection('tasks')
      .updateOne({ _id: task.id as never }, { $set: { status: 'done' } });
    const submissions = app!.get(ProjectSubmissionHandler);
    const uow = app!.get(UnitOfWork);
    const context = <T>(fn: () => Promise<T>) =>
      RequestContext.run(
        { requestId: randomUUID(), actor: { type: 'user', id: pm.userId } },
        fn,
      );
    await expect(
      context(() =>
        uow.run(async () => {
          await submissions.submit(pm, p.id);
          throw new Error('rollback-project');
        }),
      ),
    ).rejects.toThrow('rollback-project');
    expect((await projects.find(p.id))?.status).toBe('active');
    expect(
      await outbox.countDocuments({ routingKey: 'project.submitted' }),
    ).toBe(0);
    expect(
      await outbox.countDocuments({
        'envelope.pattern': 'approval.create_request',
        'envelope.data.subject.type': 'project',
      }),
    ).toBe(0);
    const submitted = await context(() => submissions.submit(pm, p.id));
    const fact = await outbox.findOne({ routingKey: 'project.submitted' });
    expect(fact?.envelope.data).toMatchObject({
      projectId: p.id,
      projectName: 'Project outbox',
      managerId: pm.userId,
      submittedBy: pm.userId,
      reviewRound: 1,
      actor: pm.userId,
    });
    expect(fact?.envelope.data).not.toHaveProperty('requestId');
    expect(
      await outbox.findOne({
        'envelope.pattern': 'approval.create_request',
        'envelope.data.subject.type': 'project',
      }),
    ).toMatchObject({
      envelope: {
        data: {
          subject: { type: 'project', id: p.id, label: 'Project outbox' },
          participants: {},
        },
      },
    });
    expect(
      await connection
        .db!.collection('project_list_view')
        .findOne({ _id: p.id as never }),
    ).toMatchObject({ status: 'submitted' });
    const edits = app!.get(ProjectReviewEntryHandler);
    await RequestContext.run(
      { requestId: randomUUID(), actor: { type: 'user', id: sm.userId } },
      () =>
        edits.add(sm, p.id, 1, submitted.version, {
          taskId: task.id,
          workDate: '2026-11-30',
          durationMinutes: 30,
        }),
    );
    expect(
      await outbox.findOne({ routingKey: 'project.review_entry_changed' }),
    ).toMatchObject({
      envelope: {
        data: { operation: 'added', actor: sm.userId },
        activity: { scope: { projectId: p.id } },
      },
    });
    const requestId = randomUUID();
    expect(
      await app!.get(ProjectSettlementHandler).reserve(requestId, p.id),
    ).toEqual({ allowed: true });
    const envelope = {
      id: randomUUID(),
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: new Date().toISOString(),
      correlationId: randomUUID(),
      actor: { type: 'user' as const, id: sm.userId },
      data: {
        requestId,
        subject: { type: 'project', id: p.id },
        decidedBy: sm.userId,
      },
    };
    await publishDecisionEvent('approved', envelope);
    await until(
      async () => (await projects.find(p.id))?.status === 'completed',
    );
    expect(
      await outbox.findOne({ routingKey: 'project.review_approved' }),
    ).toMatchObject({
      envelope: {
        data: {
          projectId: p.id,
          reviewRound: 1,
          managerId: pm.userId,
          submittedBy: pm.userId,
          requestId,
          decidedBy: sm.userId,
          settledMinutes: 30,
        },
      },
    });
    await publishDecisionEvent('approved', envelope);
    await until(() =>
      inbox.findOne({ _id: `w-resource-management:${envelope.id}` as any }),
    );
    expect(
      await outbox.countDocuments({ routingKey: 'project.review_approved' }),
    ).toBe(1);
    expect(
      await connection
        .db!.collection('project_list_view')
        .findOne({ _id: p.id as never }),
    ).toMatchObject({
      status: 'completed',
      consumedMinutes: 30,
      reservedMinutes: 0,
    });
  });

  it('refuses an auto-approved project decision from the approval service and notifies as the system', async () => {
    const pm = { userId: randomUUID(), permissions: new Set<string>() };
    const p = await commandBus.execute(
      new CreateProjectCommand(pm, {
        typeId: PROJECT_TYPE_ID,
        key: 'PSSELF',
        name: 'Self approval',
        managerId: pm.userId,
      }),
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(pm, p.id, {
        typeId: TASK_TYPE_ID,
        title: 'Only task',
      }),
    );
    await connection
      .db!.collection('tasks')
      .updateOne({ _id: task.id as never }, { $set: { status: 'done' } });
    await RequestContext.run(
      { requestId: randomUUID(), actor: { type: 'user', id: pm.userId } },
      () => app!.get(ProjectSubmissionHandler).submit(pm, p.id),
    );
    const requestId = randomUUID();
    await publishDecisionEvent('approved', {
      id: randomUUID(),
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: new Date().toISOString(),
      correlationId: randomUUID(),
      actor: { type: 'user' as const, id: pm.userId },
      data: {
        requestId,
        subject: { type: 'project', id: p.id },
        requestedBy: { type: 'user', id: pm.userId },
        decidedBy: pm.userId,
        auto: true,
      },
    });
    await until(
      async () =>
        (await projects.find(p.id))?.decision?.reasonCode ===
        'SELF_APPROVAL_NOT_ALLOWED',
    );
    expect((await projects.find(p.id))?.status).toBe('active');
    expect(
      await outbox.findOne({
        routingKey: 'project.review_rejected',
        'envelope.data.projectId': p.id,
      }),
    ).toMatchObject({
      envelope: {
        actor: { type: 'system', id: 'system:project-review' },
        data: {
          managerId: pm.userId,
          requestId,
          reasonCode: 'SELF_APPROVAL_NOT_ALLOWED',
        },
      },
    });
    expect(
      await outbox.countDocuments({
        routingKey: 'project.review_approved',
        'envelope.data.projectId': p.id,
      }),
    ).toBe(0);
  });

  it.each(['timesheet', 'manager'] as const)(
    'rolls back %s state, event and command together',
    async (operation) => {
      const actor = {
        userId: randomUUID(),
        permissions: new Set(['projects:manage-all']),
      };
      const project = await commandBus.execute(
        new CreateProjectCommand(actor, {
          typeId: PROJECT_TYPE_ID,
          key: 'ROLLBACK',
          name: 'Rollback',
          managerId: actor.userId,
        }),
      );
      await seedEntry(project.id, actor.userId);
      const uow = app!.get(UnitOfWork);
      const beforeCount = await outbox.countDocuments({});
      await expect(
        uow.run(async () => {
          if (operation === 'timesheet') {
            await commandBus.execute(
              new SubmitTimesheetCommand(actor, project.id, '2026-11-30'),
            );
          } else {
            await commandBus.execute(
              new SetProjectManagerCommand(actor, project.id, randomUUID()),
            );
          }
          uow.beforeCommit(async () => {
            const staged = await outbox
              .find({}, { session: uow.currentSession() })
              .toArray();
            expect(staged).toHaveLength(beforeCount + 2);
            expect(await outbox.countDocuments({})).toBe(beforeCount);
            expect(staged.filter((row) => row.kind === 'command')).toHaveLength(
              1,
            );
            throw new Error('rollback event and command');
          });
        }),
      ).rejects.toThrow('rollback event and command');
      expect(await outbox.countDocuments({})).toBe(beforeCount);
      expect(
        await timeTracking.sheetForWeek(project.id, '2026-11-30'),
      ).toBeNull();
      expect((await projects.find(project.id))?.managerId).toBe(actor.userId);
      expect((await projects.find(project.id))?.approvalRevision).toBe(0);
    },
  );

  it('publishes timesheet.submitted with a create command, handles rejected -> resubmit -> approved, deduplicates, and ignores non-pending events', async () => {
    const memberId = randomUUID();
    const seniorId = randomUUID();
    const requestId = randomUUID();
    const admin = {
      userId: randomUUID(),
      permissions: new Set(['projects:manage-all']),
    };
    const project = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'TSHEET',
        name: 'Timesheet Project',
        managerId: memberId,
        budgetHours: 10,
      }),
    );
    expect(project).toMatchObject({
      budgetMinutes: 600,
      consumedMinutes: 0,
      reservedMinutes: 0,
    });
    await seedEntry(project.id, memberId, 120);

    const submitted = await RequestContext.run(
      { requestId, actor: { type: 'user', id: memberId } },
      () =>
        commandBus.execute(
          new SubmitTimesheetCommand(
            { userId: memberId, permissions: new Set() },
            project.id,
            '2026-11-30',
          ),
        ),
    );
    expect(submitted).toMatchObject({ status: 'submitted', version: 1 });

    const outboxRow = await outbox.findOne({
      routingKey: 'timesheet.submitted',
    });
    expect(outboxRow).toBeTruthy();
    expect(outboxRow!.envelope).not.toHaveProperty('approval');
    const createCommand = await outbox.findOne({
      kind: 'command',
      'envelope.correlationId': requestId,
    });
    expect(
      await outbox.countDocuments({ 'envelope.correlationId': requestId }),
    ).toBe(2);
    expect(createCommand?.envelope).toMatchObject({
      source: 'w-resource-management',
      actor: { type: 'user', id: memberId },
      pattern: 'approval.create_request',
      target: 'w-manage-approval',
      version: 2,
      correlationId: requestId,
      data: {
        subject: {
          type: 'timesheet',
          id: submitted.id,
          label: 'Timesheet Timesheet Project tuần 2026-11-30',
        },
        scope: { type: 'project', id: project.id, label: 'Timesheet Project' },
        participants: {},
      },
    });
    expect(outboxRow!.envelope).toMatchObject({
      type: 'timesheet',
      action: 'submitted',
      version: 1,
      source: 'w-resource-management',
      correlationId: requestId,
      actor: { type: 'user', id: memberId },
      activity: {
        target: {
          type: 'timesheet',
          id: submitted.id,
          label: 'Timesheet Timesheet Project tuần 2026-11-30',
        },
        scope: { projectId: project.id, label: 'Timesheet Project' },
      },
      data: {
        timesheetId: submitted.id,
        projectId: project.id,
        projectName: 'Timesheet Project',
        weekStart: '2026-11-30',
        submittedBy: memberId,
      },
    });

    const relayed = await nextObserved('timesheet.submitted');
    expect(relayed.id).toBe(outboxRow!.envelope.id);

    // Reject via RabbitMQ with extra publisher fields (C-D1 stripping).
    const rejectEventId = randomUUID();
    const rejectedAt = '2026-12-08T10:00:00.000Z';
    await publishDecisionEvent('rejected', {
      id: rejectEventId,
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: rejectedAt,
      correlationId: requestId,
      actor: { type: 'user', id: seniorId },
      data: {
        requestId: randomUUID(),
        subject: {
          type: 'timesheet',
          id: submitted.id,
          label: 'Timesheet Timesheet Project tuần 2026-11-30',
        },
        requestedBy: { type: 'user', id: memberId },
        decidedBy: seniorId,
        note: 'Missing Friday hours',
      },
    });

    const rejectedSheet = await until(async () => {
      const row = await timeTracking.sheet(submitted.id);
      return row?.status === 'rejected' ? row : null;
    });
    expect(rejectedSheet).toMatchObject({
      status: 'rejected',
      reviewedBy: seniorId,
      reviewedAt: new Date(rejectedAt),
      reviewNote: 'Missing Friday hours',
      version: 2,
    });
    expect(
      await inbox.findOne({
        _id: `w-resource-management:${rejectEventId}` as any,
      }),
    ).toBeTruthy();

    // Resubmit after rejection -> clears review fields, starts new round.
    const resubmitted = await RequestContext.run(
      { requestId: randomUUID(), actor: { type: 'user', id: memberId } },
      () =>
        commandBus.execute(
          new SubmitTimesheetCommand(
            { userId: memberId, permissions: new Set() },
            project.id,
            '2026-11-30',
          ),
        ),
    );
    expect(resubmitted).toMatchObject({ status: 'submitted', version: 3 });
    expect(resubmitted).not.toHaveProperty('reviewNote');

    // Approve via RabbitMQ.
    const approveEventId = randomUUID();
    const approvedAt = '2026-12-08T11:00:00.000Z';
    const approveEnvelope: EventEnvelope<Record<string, unknown>> = {
      id: approveEventId,
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: approvedAt,
      correlationId: randomUUID(),
      actor: { type: 'user', id: seniorId },
      data: {
        requestId: randomUUID(),
        subject: { type: 'timesheet', id: submitted.id, label: 'ignored' },
        requestedBy: { type: 'user', id: memberId },
        decidedBy: seniorId,
        note: 'Approved',
        auto: false,
      },
    };
    await publishDecisionEvent('approved', approveEnvelope);

    const approvedSheet = await until(async () => {
      const row = await timeTracking.sheet(submitted.id);
      return row?.status === 'approved' ? row : null;
    });
    expect(approvedSheet).toMatchObject({
      status: 'approved',
      reviewedBy: seniorId,
      reviewedAt: new Date(approvedAt),
      reviewNote: 'Approved',
      version: 4,
    });
    // Approved hours are consumed in the same transaction (no hold: fallback path).
    expect(
      await connection.db!.collection('projects').findOne({ _id: project.id }),
    ).toMatchObject({ consumedMinutes: 120, reservedMinutes: 0 });

    // Duplicate delivery of the exact same event -> processed once, acked, no DLQ.
    await publishDecisionEvent('approved', approveEnvelope);
    await delay(300);
    expect((await timeTracking.sheet(submitted.id))?.version).toBe(4);
    expect(await queueCount(queue)).toBe(0);
    expect(await queueCount(dlq)).toBe(0);

    // Late decision event (new eventId) arriving when timesheet is already approved -> ignored & acked.
    const lateRejectId = randomUUID();
    await publishDecisionEvent('rejected', {
      id: lateRejectId,
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T12:00:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: seniorId },
      data: {
        requestId: randomUUID(),
        subject: { type: 'timesheet', id: submitted.id },
        decidedBy: seniorId,
        note: 'Late stale reject',
      },
    });
    await until(() =>
      inbox.findOne({ _id: `w-resource-management:${lateRejectId}` as any }),
    );
    expect(await timeTracking.sheet(submitted.id)).toMatchObject({
      status: 'approved',
      reviewNote: 'Approved',
      version: 4,
    });
    expect(await queueCount(dlq)).toBe(0);
  });

  it('publishes task.review_requested and project.manager_changed, handles task reject/approve -> task.completed, deduplicates, and ignores unknown/missing/non-pending events', async () => {
    const adminId = randomUUID();
    const pm1Id = randomUUID();
    const pm2Id = randomUUID();
    const memberId = randomUUID();
    const admin = {
      userId: adminId,
      permissions: new Set(['projects:manage-all']),
    };
    const member = { userId: memberId, permissions: new Set<string>() };
    const pm2 = { userId: pm2Id, permissions: new Set<string>() };

    const project = await commandBus.execute(
      new CreateProjectCommand(admin, {
        typeId: PROJECT_TYPE_ID,
        key: 'RM1',
        name: 'Resource Migration',
        managerId: pm1Id,
      }),
    );
    await projects.save(
      Project.reconstitute({
        ...(await projects.find(project.id))!,
        members: [
          {
            userId: memberId,
            addedBy: pm1Id,
            addedAt: new Date().toISOString(),
          },
        ],
        version: 2,
      }),
      1,
    );
    const task = await commandBus.execute(
      new CreateTaskCommand(member, project.id, {
        typeId: TASK_TYPE_ID,
        title: 'Migrate approvals',
        assigneeId: memberId,
      }),
    );
    await commandBus.execute(
      new ChangeTaskStatusCommand(member, task.id, 'in_progress'),
    );

    // 1. in_progress -> in_review publishes task.review_requested
    const reviewReqId = randomUUID();
    await RequestContext.run(
      { requestId: reviewReqId, actor: { type: 'user', id: memberId } },
      () =>
        commandBus.execute(
          new ChangeTaskStatusCommand(member, task.id, 'in_review'),
        ),
    );
    const reviewEvent = await nextObserved('task.review_requested');
    expect(reviewEvent).not.toHaveProperty('approval');
    const reviewCommand = await outbox.findOne({
      kind: 'command',
      'envelope.correlationId': reviewReqId,
    });
    expect(
      await outbox.countDocuments({ 'envelope.correlationId': reviewReqId }),
      // task.review_requested, task.status_changed and the approval command.
    ).toBe(3);
    expect(reviewCommand?.envelope).toMatchObject({
      source: 'w-resource-management',
      actor: { type: 'user', id: memberId },
      pattern: 'approval.create_request',
      target: 'w-manage-approval',
      version: 2,
      correlationId: reviewReqId,
      data: {
        subject: { type: 'task', id: task.id, label: 'Migrate approvals' },
        scope: { type: 'project', id: project.id, label: 'Resource Migration' },
        participants: { projectManager: [pm1Id] },
      },
    });
    expect(reviewEvent).toMatchObject({
      type: 'task',
      action: 'review_requested',
      version: 1,
      correlationId: reviewReqId,
      actor: { type: 'user', id: memberId },
      activity: {
        target: { type: 'task', id: task.id, label: 'Migrate approvals' },
        scope: { projectId: project.id, label: 'Resource Migration' },
      },
      data: {
        taskId: task.id,
        projectId: project.id,
        taskTitle: 'Migrate approvals',
        projectName: 'Resource Migration',
        managerId: pm1Id,
      },
    });

    // Manual transitions out of in_review fail with APPROVAL_PENDING.
    await expect(
      commandBus.execute(new ChangeTaskStatusCommand(pm2, task.id, 'done')),
    ).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
    await expect(
      commandBus.execute(new ChangeTaskStatusCommand(member, task.id, 'done')),
    ).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    await expect(
      commandBus.execute(
        new ChangeTaskStatusCommand(member, task.id, 'in_progress'),
      ),
    ).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });

    // 2. setManager publishes project.manager_changed (reassign approval block)
    const reassignReqId = randomUUID();
    await RequestContext.run(
      { requestId: reassignReqId, actor: { type: 'user', id: adminId } },
      () =>
        commandBus.execute(
          new SetProjectManagerCommand(admin, project.id, pm2Id),
        ),
    );
    const managerEvent = await nextObserved('project.manager_changed');
    expect(managerEvent).not.toHaveProperty('approval');
    const reassignCommand = await outbox.findOne({
      kind: 'command',
      'envelope.correlationId': reassignReqId,
    });
    expect(
      await outbox.countDocuments({ 'envelope.correlationId': reassignReqId }),
    ).toBe(2);
    expect(reassignCommand?.envelope).toMatchObject({
      source: 'w-resource-management',
      actor: { type: 'user', id: adminId },
      pattern: 'approval.update_participants',
      target: 'w-manage-approval',
      version: 1,
      correlationId: reassignReqId,
      data: {
        scope: { type: 'project', id: project.id, label: 'Resource Migration' },
        revision: 2,
        role: 'projectManager',
        userIds: [pm2Id],
      },
    });
    expect(managerEvent).toMatchObject({
      type: 'project',
      action: 'manager_changed',
      version: 1,
      correlationId: reassignReqId,
      actor: { type: 'user', id: adminId },
      activity: {
        target: {
          type: 'project',
          id: project.id,
          label: 'Resource Migration',
        },
        scope: { projectId: project.id, label: 'Resource Migration' },
      },
      data: {
        projectId: project.id,
        projectName: 'Resource Migration',
        previousManagerId: pm1Id,
        managerId: pm2Id,
      },
    });

    // 3. Reject task via RabbitMQ -> in_progress + reviewNote/reviewedBy/reviewedAt, NO task.completed.
    const taskRejectId = randomUUID();
    const taskRejectedAt = '2026-12-08T10:15:00.000Z';
    await publishDecisionEvent('rejected', {
      id: taskRejectId,
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: taskRejectedAt,
      correlationId: reviewReqId,
      actor: { type: 'user', id: pm2Id },
      data: {
        requestId: randomUUID(),
        subject: { type: 'task', id: task.id, label: 'Migrate approvals' },
        scope: { projectId: project.id, label: 'Resource Migration' },
        requestedBy: { type: 'user', id: memberId },
        decidedBy: pm2Id,
        note: 'Add edge case tests',
      },
    });
    const rejectedTask = await until(async () => {
      const row = await tasks.find(task.id);
      return row?.status === 'in_progress' ? row : null;
    });
    expect(rejectedTask).toMatchObject({
      status: 'in_progress',
      reviewedBy: pm2Id,
      reviewedAt: taskRejectedAt,
      reviewNote: 'Add edge case tests',
    });
    expect(await outbox.countDocuments({ routingKey: 'task.completed' })).toBe(
      0,
    );

    // 4. Resubmit task -> clears old reviewNote/reviewedBy/reviewedAt.
    await RequestContext.run(
      { requestId: randomUUID(), actor: { type: 'user', id: memberId } },
      () =>
        commandBus.execute(
          new ChangeTaskStatusCommand(member, task.id, 'in_review'),
        ),
    );
    const resubmittedTask = await tasks.find(task.id);
    expect(resubmittedTask?.status).toBe('in_review');
    expect(resubmittedTask).not.toHaveProperty('reviewNote');
    expect(resubmittedTask).not.toHaveProperty('reviewedBy');
    expect(resubmittedTask).not.toHaveProperty('reviewedAt');
    await nextObserved('task.review_requested');

    // 5. Approve task via RabbitMQ -> done + emits task.completed (completedBy = decidedBy, causationId = approveEvent.id).
    const taskApproveId = randomUUID();
    const taskApproveCorrId = randomUUID();
    const taskApprovedAt = '2026-12-08T10:30:00.000Z';
    const taskApproveEnvelope: EventEnvelope<Record<string, unknown>> = {
      id: taskApproveId,
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: taskApprovedAt,
      correlationId: taskApproveCorrId,
      actor: { type: 'user', id: pm2Id },
      data: {
        requestId: randomUUID(),
        subject: { type: 'task', id: task.id, label: 'Migrate approvals' },
        scope: { projectId: project.id, label: 'Resource Migration' },
        requestedBy: { type: 'user', id: memberId },
        decidedBy: pm2Id,
        note: 'Ship it',
        auto: false,
      },
    };
    await publishDecisionEvent('approved', taskApproveEnvelope);

    const completedTask = await until(async () => {
      const row = await tasks.find(task.id);
      return row?.status === 'done' ? row : null;
    });
    expect(completedTask).toMatchObject({
      status: 'done',
      reviewedBy: pm2Id,
      reviewedAt: taskApprovedAt,
      reviewNote: 'Ship it',
    });

    const completedEvent = await nextObserved('task.completed');
    expect(completedEvent).toMatchObject({
      type: 'task',
      action: 'completed',
      version: 1,
      source: 'w-resource-management',
      correlationId: taskApproveCorrId,
      causationId: taskApproveId,
      actor: { type: 'user', id: pm2Id },
      activity: {
        target: { type: 'task', id: task.id, label: 'Migrate approvals' },
        scope: { projectId: project.id, label: 'Resource Migration' },
      },
      data: {
        taskId: task.id,
        projectId: project.id,
        taskTitle: 'Migrate approvals',
        projectName: 'Resource Migration',
        completedBy: pm2Id,
        completedAt: completedTask.updatedAt,
      },
    });

    // Reopening a done task is forbidden (INVALID_TRANSITION) even for PM.
    await expect(
      commandBus.execute(
        new ChangeTaskStatusCommand(pm2, task.id, 'in_progress'),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });

    // Duplicate delivery of taskApproveEnvelope -> 1 task.completed, unchanged version, acked.
    const doneVersion = completedTask.version;
    await publishDecisionEvent('approved', taskApproveEnvelope);
    await delay(300);
    expect((await tasks.find(task.id))?.version).toBe(doneVersion);
    expect(await outbox.countDocuments({ routingKey: 'task.completed' })).toBe(
      1,
    );

    // Unknown subject.type, missing record, and non-pending task -> all ignored & acked (0 in DLQ).
    const ignoredIds = [randomUUID(), randomUUID(), randomUUID()];
    await publishDecisionEvent('approved', {
      id: ignoredIds[0],
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T10:35:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pm2Id },
      data: {
        requestId: randomUUID(),
        subject: { type: 'expense', id: randomUUID() },
        decidedBy: pm2Id,
      },
    });
    await publishDecisionEvent('rejected', {
      id: ignoredIds[1],
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T10:36:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pm2Id },
      data: {
        requestId: randomUUID(),
        subject: { type: 'task', id: randomUUID() },
        decidedBy: pm2Id,
        note: 'missing task',
      },
    });
    await publishDecisionEvent('rejected', {
      id: ignoredIds[2],
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T10:37:00.000Z',
      correlationId: randomUUID(),
      actor: { type: 'user', id: pm2Id },
      data: {
        requestId: randomUUID(),
        subject: { type: 'task', id: task.id },
        decidedBy: pm2Id,
        note: 'already done',
      },
    });

    for (const id of ignoredIds) {
      await until(() =>
        inbox.findOne({ _id: `w-resource-management:${id}` as any }),
      );
    }
    expect(await tasks.find(task.id)).toMatchObject({
      status: 'done',
      version: doneVersion,
    });
    expect(await outbox.countDocuments({ routingKey: 'task.completed' })).toBe(
      1,
    );
    expect(await queueCount(queue)).toBe(0);
    expect(await queueCount(dlq)).toBe(0);
  });

  describe.each(['changes_requested', 'withdrawn'] as const)(
    '%s consumer',
    (action) => {
      it.each(['task', 'timesheet', 'project'] as const)(
        'returns %s, deduplicates delivery and ignores a stale request after resubmission',
        async (subjectType) => {
          const actor = {
            userId: randomUUID(),
            permissions: new Set<string>(),
          };
          const context = <T>(fn: () => Promise<T>) =>
            RequestContext.run(
              {
                requestId: randomUUID(),
                actor: { type: 'user', id: actor.userId },
              },
              fn,
            );
          const project = await context(() =>
            commandBus.execute(
              new CreateProjectCommand(actor, {
                typeId: PROJECT_TYPE_ID,
                key: 'RETURN',
                name: 'Approval return',
                managerId: actor.userId,
              }),
            ),
          );
          const task = await context(() =>
            commandBus.execute(
              new CreateTaskCommand(actor, project.id, {
                typeId: TASK_TYPE_ID,
                title: 'Return task',
                assigneeId: actor.userId,
              }),
            ),
          );
          if (subjectType === 'project') {
            await connection
              .collection('tasks')
              .updateOne({ _id: task.id }, { $set: { status: 'done' } });
          }
          if (subjectType === 'timesheet')
            await seedEntry(project.id, actor.userId);
          const submit = async (): Promise<string> =>
            context(async () => {
              if (subjectType === 'project') {
                await app!
                  .get(ProjectSubmissionHandler)
                  .submit(actor, project.id);
                return project.id;
              }
              if (subjectType === 'timesheet') {
                const sheet = await commandBus.execute(
                  new SubmitTimesheetCommand(actor, project.id, '2026-11-30'),
                );
                return sheet.id;
              }
              if ((await tasks.find(task.id))?.status === 'todo')
                await commandBus.execute(
                  new ChangeTaskStatusCommand(actor, task.id, 'in_progress'),
                );
              await commandBus.execute(
                new ChangeTaskStatusCommand(actor, task.id, 'in_review'),
              );
              return task.id;
            });
          const subjectId = await submit();
          const status = async () =>
            subjectType === 'project'
              ? (await projects.find(project.id))?.status
              : subjectType === 'task'
                ? (await tasks.find(task.id))?.status
                : (await timeTracking.sheet(subjectId))?.status;
          const requestId = randomUUID();
          const event = (
            eventAction: 'created' | typeof action,
            request: string,
          ) => ({
            id: randomUUID(),
            type: 'approval_request',
            action: eventAction,
            version: eventAction === 'created' ? 2 : 1,
            source: 'w-manage-approval',
            occurredAt: new Date().toISOString(),
            correlationId: randomUUID(),
            actor: { type: 'user' as const, id: actor.userId },
            data: {
              requestId: request,
              subject: { type: subjectType, id: subjectId },
              decidedBy: actor.userId,
              decidedAt: new Date().toISOString(),
              note: 'Please edit',
              withdrawnBy: actor.userId,
              withdrawnAt: new Date().toISOString(),
              approverIds: [actor.userId],
            },
          });
          const created = event('created', requestId);
          await publishDecisionEvent('created', created);
          await until(() =>
            inbox.findOne({
              _id: `w-resource-management:${created.id}` as any,
            }),
          );
          const returned = event(action, requestId);
          await publishDecisionEvent(action, returned);
          const returnedStatus =
            subjectType === 'task'
              ? 'in_progress'
              : subjectType === 'timesheet'
                ? 'draft'
                : 'active';
          await until(async () => (await status()) === returnedStatus);
          await publishDecisionEvent(action, returned);
          await until(() =>
            inbox.findOne({
              _id: `w-resource-management:${returned.id}` as any,
            }),
          );
          expect(
            await inbox.countDocuments({
              _id: `w-resource-management:${returned.id}` as any,
            }),
          ).toBe(1);
          await submit();
          const pendingStatus =
            subjectType === 'task' ? 'in_review' : 'submitted';
          // No new created event has bound the next request yet: history must still reject the old request.
          const stale = { ...returned, id: randomUUID() };
          await publishDecisionEvent(action, stale);
          await until(() =>
            inbox.findOne({ _id: `w-resource-management:${stale.id}` as any }),
          );
          expect(await status()).toBe(pendingStatus);
          const nextCreated = event('created', randomUUID());
          await publishDecisionEvent('created', nextCreated);
          await until(() =>
            inbox.findOne({
              _id: `w-resource-management:${nextCreated.id}` as any,
            }),
          );
          const staleAfterBinding = { ...returned, id: randomUUID() };
          await publishDecisionEvent(action, staleAfterBinding);
          await until(() =>
            inbox.findOne({
              _id: `w-resource-management:${staleAfterBinding.id}` as any,
            }),
          );
          expect(await status()).toBe(pendingStatus);
          expect(
            await connection
              .collection(OUTBOX_COLLECTION)
              .countDocuments({ routingKey: 'task.completed' }),
          ).toBe(0);
        },
      );
    },
  );
});
