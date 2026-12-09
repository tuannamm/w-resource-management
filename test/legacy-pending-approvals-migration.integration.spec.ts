import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { NestFactory } from '@nestjs/core';
import { createConnection, type Connection } from 'mongoose';
import { UnitOfWork } from '@lib-infrastructure/database';
import { OUTBOX_COLLECTION } from '@lib-infrastructure/events';
import { AppModule } from '../src/app.module';
import { PROJECT_TIMESHEET_MODEL_MIGRATION_ID } from '../src/infrastructure/persistence/mongoose/migrations/reset-project-timesheet-model.migration';
import {
  LEGACY_PENDING_APPROVALS_MIGRATION_ID,
  RESOURCE_MIGRATIONS_COLLECTION,
  ResetLegacyPendingApprovalsMigration,
} from '../src/infrastructure/persistence/mongoose/migrations/reset-legacy-pending-approvals.migration';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import { MongooseTimeTrackingRepository } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-time-tracking.repository';

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('O3 migration integration: reset legacy pending approvals (real Mongo rs)', () => {
  const connections: Connection[] = [];

  async function openDb(namePrefix: string): Promise<Connection> {
    const uri = new URL(process.env.W1_MONGO_URI!);
    uri.pathname = `/${namePrefix}_${randomUUID().replaceAll('-', '')}`;
    const conn = await createConnection(uri.toString()).asPromise();
    connections.push(conn);
    return conn;
  }

  afterAll(async () => {
    for (const conn of connections) {
      try {
        await conn.dropDatabase();
      } finally {
        await conn.close();
      }
    }
  });

  it('resets legacy submitted timesheets and active in_review tasks once, preserves optimistic locks, and skips new records on rerun', async () => {
    const conn = await openDb('o3_once');
    const uow = new UnitOfWork(conn);
    const taskRepo = new MongoTaskRepository(conn, uow);
    const tsRepo = new MongooseTimeTrackingRepository(conn, uow);
    await taskRepo.ensureIndexes();
    await tsRepo.ensureIndexes();

    const oldDate = new Date('2026-12-01T08:00:00.000Z');
    const migrationTime = new Date('2026-12-08T09:00:00.000Z');
    const timesheets = conn.db!.collection<any>('timesheets');
    const tasks = conn.db!.collection<any>('tasks');

    const legacyTs1 = randomUUID();
    const legacyTs2 = randomUUID();
    const draftTs = randomUUID();
    const approvedTs = randomUUID();
    const rejectedTs = randomUUID();

    await timesheets.insertMany([
      {
        _id: legacyTs1,
        userId: randomUUID(),
        weekStart: '2026-11-16',
        status: 'submitted',
        submittedAt: oldDate,
        reviewedBy: 'stale-reviewer',
        reviewedAt: oldDate,
        reviewNote: 'stale note',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 1,
      },
      {
        _id: legacyTs2,
        userId: randomUUID(),
        weekStart: '2026-11-23',
        status: 'submitted',
        submittedAt: oldDate,
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 3,
      },
      {
        _id: draftTs,
        userId: randomUUID(),
        weekStart: '2026-11-09',
        status: 'draft',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 1,
      },
      {
        _id: approvedTs,
        userId: randomUUID(),
        weekStart: '2026-11-02',
        status: 'approved',
        submittedAt: oldDate,
        reviewedBy: 'senior-1',
        reviewedAt: oldDate,
        reviewNote: 'OK',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 2,
      },
      {
        _id: rejectedTs,
        userId: randomUUID(),
        weekStart: '2026-10-26',
        status: 'rejected',
        submittedAt: oldDate,
        reviewedBy: 'senior-1',
        reviewedAt: oldDate,
        reviewNote: 'Fix',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 2,
      },
    ]);

    const projectId = randomUUID();
    const legacyTask1 = randomUUID();
    const legacyTask2 = randomUUID();
    const deletedReviewTask = randomUUID();
    const todoTask = randomUUID();
    const inProgressTask = randomUUID();
    const doneTask = randomUUID();

    await tasks.insertMany([
      {
        _id: legacyTask1,
        projectId,
        number: 1,
        title: 'Legacy Review 1',
        status: 'in_review',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'u1',
        labels: [],
        createdBy: 'u1',
        reviewedBy: 'old-pm',
        reviewedAt: oldDate,
        reviewNote: 'old note',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 1,
        deletedAt: null,
      },
      {
        _id: legacyTask2,
        projectId,
        number: 2,
        title: 'Legacy Review 2',
        status: 'in_review',
        priority: 'high',
        assigneeId: 'u2',
        reporterId: 'u1',
        labels: [],
        createdBy: 'u1',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 2,
        deletedAt: null,
      },
      {
        _id: deletedReviewTask,
        projectId,
        number: 3,
        title: 'Deleted Review',
        status: 'in_review',
        priority: 'low',
        assigneeId: null,
        reporterId: 'u1',
        labels: [],
        createdBy: 'u1',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 1,
        deletedAt: oldDate,
      },
      {
        _id: todoTask,
        projectId,
        number: 4,
        title: 'Todo',
        status: 'todo',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'u1',
        labels: [],
        createdBy: 'u1',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 1,
        deletedAt: null,
      },
      {
        _id: inProgressTask,
        projectId,
        number: 5,
        title: 'In Progress',
        status: 'in_progress',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'u1',
        labels: [],
        createdBy: 'u1',
        reviewedBy: 'pm',
        reviewedAt: oldDate,
        reviewNote: 'keep rejected note',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 3,
        deletedAt: null,
      },
      {
        _id: doneTask,
        projectId,
        number: 6,
        title: 'Done',
        status: 'done',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'u1',
        labels: [],
        createdBy: 'u1',
        reviewedBy: 'pm',
        reviewedAt: oldDate,
        reviewNote: 'done note',
        createdAt: oldDate,
        updatedAt: oldDate,
        version: 4,
        deletedAt: null,
      },
    ]);

    const migration = new ResetLegacyPendingApprovalsMigration(conn, uow, {
      now: () => migrationTime,
    });

    const first = await migration.run();
    expect(first).toEqual({
      applied: true,
      timesheetsReset: 2,
      tasksReset: 2,
    });

    const loadedTs1 = await tsRepo.sheet(legacyTs1);
    expect(loadedTs1).toMatchObject({
      id: legacyTs1,
      status: 'draft',
      updatedAt: migrationTime,
      version: 2,
    });
    expect(loadedTs1).not.toHaveProperty('submittedAt');
    expect(loadedTs1).not.toHaveProperty('reviewedBy');
    expect(loadedTs1).not.toHaveProperty('reviewedAt');
    expect(loadedTs1).not.toHaveProperty('reviewNote');

    const loadedTs2 = await tsRepo.sheet(legacyTs2);
    expect(loadedTs2).toMatchObject({
      id: legacyTs2,
      status: 'draft',
      updatedAt: migrationTime,
      version: 4,
    });
    expect(loadedTs2).not.toHaveProperty('submittedAt');

    // Optimistic lock works on migrated version.
    await tsRepo.saveSheet(
      { ...loadedTs1!, status: 'submitted', version: 3 },
      2,
    );
    expect((await tsRepo.sheet(legacyTs1))?.version).toBe(3);

    // Other timesheet statuses stay untouched.
    expect(await tsRepo.sheet(draftTs)).toMatchObject({ status: 'draft', version: 1 });
    expect(await tsRepo.sheet(approvedTs)).toMatchObject({
      status: 'approved',
      reviewNote: 'OK',
      version: 2,
    });
    expect(await tsRepo.sheet(rejectedTs)).toMatchObject({
      status: 'rejected',
      reviewNote: 'Fix',
      version: 2,
    });

    const loadedTask1 = await taskRepo.find(legacyTask1);
    expect(loadedTask1).toMatchObject({
      id: legacyTask1,
      status: 'in_progress',
      updatedAt: migrationTime.toISOString(),
      version: 2,
    });
    expect(loadedTask1).not.toHaveProperty('reviewedBy');
    expect(loadedTask1).not.toHaveProperty('reviewedAt');
    expect(loadedTask1).not.toHaveProperty('reviewNote');

    const loadedTask2 = await taskRepo.find(legacyTask2);
    expect(loadedTask2).toMatchObject({
      id: legacyTask2,
      status: 'in_progress',
      updatedAt: migrationTime.toISOString(),
      version: 3,
    });

    // Optimistic lock works on migrated task version.
    expect(
      await taskRepo.save(
        { ...loadedTask1!, title: 'Updated after migration', version: 3 },
        2,
      ),
    ).toBe(true);

    // Soft-deleted & other statuses remain untouched.
    const rawDeleted = await tasks.findOne({ _id: deletedReviewTask });
    expect(rawDeleted).toMatchObject({ status: 'in_review', version: 1 });
    expect(await taskRepo.find(todoTask)).toMatchObject({ status: 'todo', version: 1 });
    expect(await taskRepo.find(inProgressTask)).toMatchObject({
      status: 'in_progress',
      reviewNote: 'keep rejected note',
      version: 3,
    });
    expect(await taskRepo.find(doneTask)).toMatchObject({
      status: 'done',
      reviewNote: 'done note',
      version: 4,
    });

    // Marker stored, no events emitted.
    const markers = await conn.db!
      .collection(RESOURCE_MIGRATIONS_COLLECTION)
      .find({})
      .toArray();
    expect(markers).toEqual([
      {
        _id: LEGACY_PENDING_APPROVALS_MIGRATION_ID,
        appliedAt: migrationTime,
      },
    ]);
    expect(await conn.db!.collection(OUTBOX_COLLECTION).countDocuments()).toBe(0);

    // Insert new post-migration submitted timesheet and in_review task -> rerun must NOT touch them.
    const newTsId = randomUUID();
    const newTaskId = randomUUID();
    const postDate = new Date('2026-12-08T10:00:00.000Z');
    await timesheets.insertOne({
      _id: newTsId,
      userId: randomUUID(),
      weekStart: '2026-12-07',
      status: 'submitted',
      submittedAt: postDate,
      createdAt: postDate,
      updatedAt: postDate,
      version: 1,
    });
    await tasks.insertOne({
      _id: newTaskId,
      projectId,
      number: 7,
      title: 'Post-migration review',
      status: 'in_review',
      priority: 'medium',
      assigneeId: null,
      reporterId: 'u1',
      labels: [],
      createdBy: 'u1',
      createdAt: postDate,
      updatedAt: postDate,
      version: 1,
      deletedAt: null,
    });

    const second = await migration.run();
    expect(second).toEqual({
      applied: false,
      timesheetsReset: 0,
      tasksReset: 0,
    });
    expect(await tsRepo.sheet(newTsId)).toMatchObject({
      status: 'submitted',
      version: 1,
    });
    expect(await taskRepo.find(newTaskId)).toMatchObject({
      status: 'in_review',
      version: 1,
    });
  }, 30_000);

  it('applies exactly once when two instances start concurrently on the same replica set', async () => {
    const conn1 = await openDb('o3_concurrent');
    const conn2 = await createConnection(process.env.W1_MONGO_URI!, {
      dbName: conn1.name,
    }).asPromise();
    connections.push(conn2);

    const tsId = randomUUID();
    const taskId = randomUUID();
    const oldDate = new Date('2026-12-01T08:00:00.000Z');
    await conn1.db!.collection<any>('timesheets').insertOne({
      _id: tsId,
      userId: randomUUID(),
      weekStart: '2026-11-30',
      status: 'submitted',
      submittedAt: oldDate,
      createdAt: oldDate,
      updatedAt: oldDate,
      version: 1,
    });
    await conn1.db!.collection<any>('tasks').insertOne({
      _id: taskId,
      projectId: randomUUID(),
      number: 1,
      title: 'Concurrent Task',
      status: 'in_review',
      priority: 'medium',
      assigneeId: null,
      reporterId: 'u1',
      labels: [],
      createdBy: 'u1',
      createdAt: oldDate,
      updatedAt: oldDate,
      version: 1,
      deletedAt: null,
    });

    const m1 = new ResetLegacyPendingApprovalsMigration(conn1, new UnitOfWork(conn1));
    const m2 = new ResetLegacyPendingApprovalsMigration(conn2, new UnitOfWork(conn2));

    const results = await Promise.all([m1.run(), m2.run()]);
    const applied = results.filter((r) => r.applied);
    const skipped = results.filter((r) => !r.applied);

    expect(applied).toEqual([
      { applied: true, timesheetsReset: 1, tasksReset: 1 },
    ]);
    expect(skipped).toEqual([
      { applied: false, timesheetsReset: 0, tasksReset: 0 },
    ]);

    expect(
      await conn1.db!.collection<any>('timesheets').findOne({ _id: tsId }),
    ).toMatchObject({ status: 'draft', version: 2 });
    expect(
      await conn1.db!.collection<any>('tasks').findOne({ _id: taskId }),
    ).toMatchObject({ status: 'in_progress', version: 2 });
    expect(
      await conn1.db!.collection(RESOURCE_MIGRATIONS_COLLECTION).countDocuments(),
    ).toBe(1);
  }, 30_000);

  it('runs automatically during AppModule app.init() before RabbitMQ or RPC microservices start', async () => {
    const conn = await openDb('o3_app_init');
    const tsId = randomUUID();
    const taskId = randomUUID();
    const oldDate = new Date('2026-12-01T08:00:00.000Z');
    await conn.db!.collection<any>('timesheets').insertOne({
      _id: tsId,
      userId: randomUUID(),
      weekStart: '2026-11-30',
      status: 'submitted',
      submittedAt: oldDate,
      createdAt: oldDate,
      updatedAt: oldDate,
      version: 1,
    });
    await conn.db!.collection<any>('tasks').insertOne({
      _id: taskId,
      projectId: randomUUID(),
      number: 1,
      title: 'Boot Task',
      status: 'in_review',
      priority: 'medium',
      assigneeId: null,
      reporterId: 'u1',
      labels: [],
      createdBy: 'u1',
      createdAt: oldDate,
      updatedAt: oldDate,
      version: 1,
      deletedAt: null,
    });

    const registryPort = await freePort();
    const registryServer: HttpServer = createHttpServer((req, res) => {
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
      registryServer.listen(registryPort, '127.0.0.1', resolve),
    );

    const savedEnv = { ...process.env };
    const dbUri = new URL(process.env.W1_MONGO_URI!);
    dbUri.pathname = `/${conn.name}`;
    const app = await NestFactory.create(
      AppModule.forRoot({
        env: {
          SERVICE_NAME: 'w-resource-management',
          PORT: String(await freePort()),
          HEALTH_PORT: String(await freePort()),
          REGISTRY_URL: `http://127.0.0.1:${registryPort}`,
          MONGODB_URI: dbUri.toString(),
          RABBITMQ_URI:
            process.env.RESOURCE_INTEGRATION_RABBITMQ_URI ??
            'amqp://guest:guest@127.0.0.1:5672',
          RABBITMQ_QUEUE: `o3-boot-${randomUUID().slice(0, 8)}`,
          RABBITMQ_EXCHANGE: `pm.events.o3.${randomUUID().slice(0, 8)}`,
        },
        relay: { intervalMs: 60_000 },
      }),
      { logger: false, abortOnError: false },
    );

    try {
      process.env.SERVICE_NAME = 'w-resource-management';
      // The wipe migration is covered by its own suite; here its marker is already set.
      await conn.db!.collection(RESOURCE_MIGRATIONS_COLLECTION).insertOne({
        _id: PROJECT_TIMESHEET_MODEL_MIGRATION_ID,
        appliedAt: new Date(),
      } as any);
      await app.init();

      expect(
        await conn.db!.collection<any>('timesheets').findOne({ _id: tsId }),
      ).toMatchObject({ status: 'draft', version: 2 });
      expect(
        await conn.db!.collection<any>('tasks').findOne({ _id: taskId }),
      ).toMatchObject({ status: 'in_progress', version: 2 });
      expect(
        await conn.db!
          .collection<any>(RESOURCE_MIGRATIONS_COLLECTION)
          .findOne({ _id: LEGACY_PENDING_APPROVALS_MIGRATION_ID }),
      ).toBeTruthy();
      expect(await conn.db!.collection(OUTBOX_COLLECTION).countDocuments()).toBe(
        0,
      );
    } finally {
      await app.close().catch(() => undefined);
      await new Promise<void>((resolve) =>
        registryServer.close(() => resolve()),
      );
      for (const key of Object.keys(process.env)) {
        if (!(key in savedEnv)) delete process.env[key];
      }
      Object.assign(process.env, savedEnv);
    }
  }, 30_000);
});
