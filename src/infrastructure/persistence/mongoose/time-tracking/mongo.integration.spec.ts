import { randomUUID } from 'node:crypto';
import { createConnection, type Connection } from 'mongoose';
import { MongooseTimeTrackingRepository } from './mongoose-time-tracking.repository';
import { MongooseProjectFactsAdapter } from './mongoose-project-facts.adapter';
import { SystemClock } from './system-clock';
import { makeHandlers } from '../../../../application/time-tracking/handler-fixture';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
  RejectTimesheetCommand,
} from '../../../../application/time-tracking/time-tracking.commands';
import {
  ListMyTimeEntriesQuery,
  ListTimesheetsQuery,
} from '../../../../application/time-tracking/time-tracking.queries';
const mongoDescribe = process.env.TIME_TRACKING_MONGO_URI
  ? describe
  : describe.skip;
mongoDescribe('Mongo integration (session-labeled Docker Mongo)', () => {
  let connection: Connection;
  let repo: MongooseTimeTrackingRepository;
  let facts: MongooseProjectFactsAdapter;
  let handlers: ReturnType<typeof makeHandlers>;
  const userId = randomUUID();
  const projectId = randomUUID();
  const taskId = randomUUID();
  const actor = { userId, permissions: new Set<string>() };
  const input = {
    projectId,
    taskId,
    workDate: '2026-11-30',
    durationMinutes: 60,
  };
  beforeAll(async () => {
    connection = await createConnection(process.env.TIME_TRACKING_MONGO_URI!, {
      dbName: `w2_${randomUUID()}`,
      autoIndex: false, // same as DatabaseModule
    }).asPromise();
    repo = new MongooseTimeTrackingRepository(connection);
    await repo.ensureIndexes();
    facts = new MongooseProjectFactsAdapter(connection);
    handlers = makeHandlers(
      repo,
      facts,
      {
        now: () => new Date('2026-12-01T00:00:00Z'),
        today: () => '2026-12-01',
      },
      { next: randomUUID },
    );
  }, 30000);
  beforeEach(async () => {
    for (const collection of [
      'time_entries',
      'timesheets',
      'projects',
      'tasks',
    ])
      await connection.db!.collection(collection).deleteMany({});
    await connection.db!.collection<{ _id: string }>('projects').insertOne({
      _id: projectId,
      managerId: userId,
      status: 'active',
      members: [],
      deletedAt: null,
    } as any);
    await connection.db!.collection<{ _id: string }>('tasks').insertOne({
      _id: taskId,
      projectId,
      status: 'todo',
      deletedAt: null,
    } as any);
  });
  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });
  it('persists via handler and returns idempotent create with expected indexes', async () => {
    const handler = handlers.create;
    const first = await handler.execute(
      new CreateTimeEntryCommand(actor, input, 'key'),
    );
    expect(
      await handler.execute(new CreateTimeEntryCommand(actor, input, 'key')),
    ).toEqual(first);
    expect(
      await connection.db!.collection('time_entries').countDocuments(),
    ).toBe(1);
    const indexes = await connection.db!.collection('time_entries').indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: { userId: 1, weekStart: 1 } }),
        expect.objectContaining({
          key: { createdBy: 1, idempotencyKey: 1 },
          unique: true,
        }),
      ]),
    );
  });
  it('autoIndex off: ensureIndexes still makes (userId, weekStart) unique on timesheets', async () => {
    const sheets = connection.db!.collection<{ _id: string }>('timesheets');
    expect(await sheets.indexes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: { userId: 1, weekStart: 1 },
          unique: true,
        }),
      ]),
    );
    const sheet = { userId, weekStart: '2026-11-23', status: 'draft' };
    await sheets.insertOne({ _id: randomUUID(), ...sheet });
    await expect(
      sheets.insertOne({ _id: randomUUID(), ...sheet }),
    ).rejects.toMatchObject({ code: 11000 });
  });
  it('removes the idempotency key on hard delete without a tombstone', async () => {
    const first = await handlers.create.execute(
      new CreateTimeEntryCommand(actor, input, 'deleted-key'),
    );
    await handlers.delete.execute(new DeleteTimeEntryCommand(actor, first.id));
    expect(await repo.idempotentEntry(userId, 'deleted-key')).toBeNull();
    const retried = await handlers.create.execute(
      new CreateTimeEntryCommand(actor, input, 'deleted-key'),
    );
    expect(retried.id).not.toBe(first.id);
    expect(
      await connection.db!.collection('time_entries').countDocuments(),
    ).toBe(1);
  });
  it('deduplicates simultaneous repository creates', async () => {
    await handlers.create.execute(
      new CreateTimeEntryCommand(actor, input, 'same'),
    );
    const entry = (
      await repo.entries({ userId, from: input.workDate, to: input.workDate })
    )[0];
    const results = await Promise.all([
      repo.createEntry({ ...entry, id: randomUUID() }),
      repo.createEntry({ ...entry, id: randomUUID() }),
    ]);
    expect(results.map((row) => row.id)).toEqual([entry.id, entry.id]);
  });
  it('facts only return active/not-deleted task relations', async () => {
    expect(await facts.taskBelongsTo(taskId, randomUUID())).toBe(false);
    await connection
      .db!.collection('tasks')
      .updateMany({}, { $set: { deletedAt: new Date() } });
    await expect(
      handlers.create.execute(new CreateTimeEntryCommand(actor, input)),
    ).rejects.toThrow(
      expect.objectContaining({ code: 'TASK_PROJECT_MISMATCH' }),
    );
    await connection
      .db!.collection('projects')
      .updateMany({}, { $set: { deletedAt: new Date() } });
    expect(await facts.project(projectId)).toBeNull();
  });
  it('enforces daily totals and both week locks against persisted documents', async () => {
    const entry = await handlers.create.execute(
      new CreateTimeEntryCommand(actor, {
        ...input,
        durationMinutes: 1440,
      }),
    );
    await expect(
      handlers.create.execute(new CreateTimeEntryCommand(actor, input)),
    ).rejects.toThrow(
      expect.objectContaining({ code: 'DAILY_LIMIT_EXCEEDED' }),
    );
    await handlers.update.execute(
      new UpdateTimeEntryCommand(actor, entry.id, { note: 'kept' }),
    );
    const sheet = await handlers.submit.execute(
      new SubmitTimesheetCommand(actor, '2026-11-30'),
    );
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(actor, entry.id, { workDate: '2026-11-23' }),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'TIMESHEET_LOCKED' }));
    await handlers.reject.execute(
      new RejectTimesheetCommand(
        { userId: randomUUID(), permissions: new Set() },
        sheet.id!,
        'fix',
      ),
    );
    await handlers.delete.execute(new DeleteTimeEntryCommand(actor, entry.id));
    expect(await repo.entry(entry.id, userId)).toBeNull();
  });
  it('detects stale version and simultaneous first submit', async () => {
    const sheet = await handlers.submit.execute(
      new SubmitTimesheetCommand(actor, '2026-11-30'),
    );
    const stored = (await repo.sheet(sheet.id!))!;
    await repo.saveSheet({ ...stored, version: 2, status: 'approved' }, 1);
    await expect(
      repo.saveSheet({ ...stored, version: 2, status: 'rejected' }, 1),
    ).rejects.toThrow(expect.objectContaining({ code: 'CONCURRENT_UPDATE' }));
    const results = await Promise.allSettled([
      handlers.submit.execute(new SubmitTimesheetCommand(actor, '2026-11-23')),
      handlers.submit.execute(new SubmitTimesheetCommand(actor, '2026-11-23')),
    ]);
    expect(results.filter((row) => row.status === 'fulfilled')).toHaveLength(1);
    expect(
      await connection
        .db!.collection('timesheets')
        .countDocuments({ weekStart: '2026-11-23' }),
    ).toBe(1);
  });
  it('filters ranges and orders entries and review queue', async () => {
    await handlers.create.execute(new CreateTimeEntryCommand(actor, input));
    await handlers.create.execute(
      new CreateTimeEntryCommand(actor, { ...input, workDate: '2026-11-29' }),
    );
    const result = await handlers.listMine.execute(
      new ListMyTimeEntriesQuery(actor, '2026-11-01', '2026-11-30'),
    );
    expect(result.items.map((entry) => entry.workDate)).toEqual([
      '2026-11-29',
      '2026-11-30',
    ]);
    await handlers.submit.execute(
      new SubmitTimesheetCommand(actor, '2026-11-23'),
    );
    await handlers.submit.execute(
      new SubmitTimesheetCommand(actor, '2026-11-30'),
    );
    expect(
      (
        await handlers.list.execute(
          new ListTimesheetsQuery({ page: 1, limit: 1 }),
        )
      ).items[0].weekStart,
    ).toBe('2026-11-30');
    expect(
      (
        await handlers.list.execute(
          new ListTimesheetsQuery({ page: 1, limit: 1 }),
        )
      ).total,
    ).toBe(2);
  });
});
it('SystemClock uses configured timezone across UTC midnight', () => {
  const clock = new SystemClock();
  jest.spyOn(clock, 'now').mockReturnValue(new Date('2026-11-30T18:00:00Z'));
  expect(clock.today()).toBe('2026-12-01');
  const utc = new SystemClock('UTC');
  jest.spyOn(utc, 'now').mockReturnValue(new Date('2026-11-30T18:00:00Z'));
  expect(utc.today()).toBe('2026-11-30');
});
