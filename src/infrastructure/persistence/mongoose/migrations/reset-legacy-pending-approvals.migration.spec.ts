import { Logger } from '@nestjs/common';
import type { DatabaseConnection, UnitOfWork } from '@lib-infrastructure/database';
import {
  LEGACY_PENDING_APPROVALS_MIGRATION_ID,
  RESOURCE_MIGRATIONS_COLLECTION,
  ResetLegacyPendingApprovalsMigration,
} from './reset-legacy-pending-approvals.migration';

function setup(options?: {
  existingMarker?: boolean;
  insertError?: unknown;
  timesheetModifiedCount?: number;
  taskModifiedCount?: number;
}) {
  const session = { id: 'tx-session' };
  const now = new Date('2026-12-08T10:00:00.000Z');
  const migrationsFindOne = jest.fn(async () =>
    options?.existingMarker
      ? { _id: LEGACY_PENDING_APPROVALS_MIGRATION_ID, appliedAt: now }
      : null,
  );
  const migrationsInsertOne = jest.fn(async () => {
    if (options?.insertError) throw options.insertError;
    return { acknowledged: true, insertedId: LEGACY_PENDING_APPROVALS_MIGRATION_ID };
  });
  const timesheetsUpdateMany = jest.fn(async () => ({
    modifiedCount: options?.timesheetModifiedCount ?? 2,
  }));
  const tasksUpdateMany = jest.fn(async () => ({
    modifiedCount: options?.taskModifiedCount ?? 3,
  }));
  const createCollection = jest.fn(async () => undefined);
  const collection = jest.fn((name: string) => {
    if (name === RESOURCE_MIGRATIONS_COLLECTION) {
      return { findOne: migrationsFindOne, insertOne: migrationsInsertOne };
    }
    if (name === 'timesheets') {
      return { updateMany: timesheetsUpdateMany };
    }
    if (name === 'tasks') {
      return { updateMany: tasksUpdateMany };
    }
    throw new Error(`Unexpected collection ${name}`);
  });
  const connection = { db: { collection, createCollection } } as unknown as DatabaseConnection;
  const run = jest.fn(async (fn: () => Promise<any>) => fn());
  const uow = {
    run,
    currentSession: () => session,
  } as unknown as Pick<UnitOfWork, 'run' | 'currentSession'>;
  const migration = new ResetLegacyPendingApprovalsMigration(connection, uow, {
    now: () => now,
  });
  return {
    migration,
    now,
    session,
    run,
    createCollection,
    migrationsFindOne,
    migrationsInsertOne,
    timesheetsUpdateMany,
    tasksUpdateMany,
  };
}

describe('ResetLegacyPendingApprovalsMigration', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('skips without opening a transaction when the marker already exists', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const { migration, run, createCollection } = setup({ existingMarker: true });

    const result = await migration.run();

    expect(result).toEqual({
      applied: false,
      timesheetsReset: 0,
      tasksReset: 0,
    });
    expect(createCollection).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('inserts marker and resets submitted timesheets and active in_review tasks in the same transaction', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const {
      migration,
      now,
      session,
      run,
      createCollection,
      migrationsInsertOne,
      timesheetsUpdateMany,
      tasksUpdateMany,
    } = setup({ timesheetModifiedCount: 4, taskModifiedCount: 5 });

    const result = await migration.run();

    expect(result).toEqual({
      applied: true,
      timesheetsReset: 4,
      tasksReset: 5,
    });
    expect(createCollection).toHaveBeenCalledWith(RESOURCE_MIGRATIONS_COLLECTION);
    expect(run).toHaveBeenCalledTimes(1);
    expect(migrationsInsertOne).toHaveBeenCalledWith(
      { _id: LEGACY_PENDING_APPROVALS_MIGRATION_ID, appliedAt: now },
      { session },
    );
    expect(timesheetsUpdateMany).toHaveBeenCalledWith(
      { status: 'submitted' },
      {
        $set: { status: 'draft', updatedAt: now },
        $unset: {
          submittedAt: '',
          reviewedBy: '',
          reviewedAt: '',
          reviewNote: '',
        },
        $inc: { version: 1 },
      },
      { session },
    );
    expect(tasksUpdateMany).toHaveBeenCalledWith(
      { status: 'in_review', deletedAt: null },
      {
        $set: { status: 'in_progress', updatedAt: now },
        $unset: {
          reviewedBy: '',
          reviewedAt: '',
          reviewNote: '',
        },
        $inc: { version: 1 },
      },
      { session },
    );
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(
      `Applied ${LEGACY_PENDING_APPROVALS_MIGRATION_ID}: timesheetsReset=4, tasksReset=5`,
    );
  });

  it('returns not-applied without throwing on a non-transient DuplicateKey error', async () => {
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    const dup = Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    const { migration, timesheetsUpdateMany, tasksUpdateMany } = setup({
      insertError: dup,
    });

    await expect(migration.run()).resolves.toEqual({
      applied: false,
      timesheetsReset: 0,
      tasksReset: 0,
    });
    expect(timesheetsUpdateMany).not.toHaveBeenCalled();
    expect(tasksUpdateMany).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('rethrows TransientTransactionError so UnitOfWork can retry', async () => {
    const transient = Object.assign(new Error('WriteConflict'), {
      code: 11000,
      errorLabels: ['TransientTransactionError'],
    });
    const { migration } = setup({ insertError: transient });

    await expect(migration.run()).rejects.toBe(transient);
  });
});
