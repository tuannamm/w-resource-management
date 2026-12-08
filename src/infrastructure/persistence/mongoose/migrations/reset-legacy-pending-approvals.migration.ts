import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { DatabaseConnection, UnitOfWork } from '@lib-infrastructure/database';

export const RESOURCE_MIGRATIONS_COLLECTION = 'resource_migrations';
export const LEGACY_PENDING_APPROVALS_MIGRATION_ID =
  '2026-12-reset-legacy-pending-approvals';

export interface LegacyPendingApprovalsMigrationResult {
  readonly applied: boolean;
  readonly timesheetsReset: number;
  readonly tasksReset: number;
}

export interface MigrationClock {
  now(): Date;
}

class AlreadyAppliedError extends Error {
  constructor() {
    super('Legacy pending approvals migration already applied');
    this.name = 'AlreadyAppliedError';
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; codeName?: unknown };
  return candidate.code === 11000 || candidate.codeName === 'DuplicateKey';
}

function isTransientTransactionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    hasErrorLabel?: (label: string) => boolean;
    errorLabels?: unknown;
  };
  if (typeof candidate.hasErrorLabel === 'function') {
    try {
      if (candidate.hasErrorLabel('TransientTransactionError')) return true;
    } catch {
      // Fall back to errorLabels array inspection.
    }
  }
  return (
    Array.isArray(candidate.errorLabels) &&
    candidate.errorLabels.includes('TransientTransactionError')
  );
}

/**
 * One-time startup migration for O3: resets legacy pending approval records
 * (`timesheets.status = 'submitted' -> 'draft'` and active `tasks.status = 'in_review' -> 'in_progress'`)
 * before the worker starts serving RPC or RabbitMQ events, without publishing domain events.
 */
@Injectable()
export class ResetLegacyPendingApprovalsMigration implements OnModuleInit {
  private readonly logger = new Logger(
    ResetLegacyPendingApprovalsMigration.name,
  );

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly uow: Pick<UnitOfWork, 'run' | 'currentSession'>,
    private readonly clock: MigrationClock = { now: () => new Date() },
  ) {}

  async onModuleInit(): Promise<void> {
    await this.run();
  }

  async run(): Promise<LegacyPendingApprovalsMigrationResult> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }
    const migrations = db.collection<{ _id: string; appliedAt: Date }>(
      RESOURCE_MIGRATIONS_COLLECTION,
    );

    if (
      await migrations.findOne({ _id: LEGACY_PENDING_APPROVALS_MIGRATION_ID })
    ) {
      return { applied: false, timesheetsReset: 0, tasksReset: 0 };
    }

    // Pre-create outside transaction so concurrent startup replicas never hit catalog conflicts.
    await db
      .createCollection(RESOURCE_MIGRATIONS_COLLECTION)
      .catch((error: unknown) => {
        if ((error as { code?: number })?.code !== 48) throw error;
      });

    let result: LegacyPendingApprovalsMigrationResult;
    try {
      result = await this.uow.run(async () => {
        const session = this.uow.currentSession();
        if (
          await migrations.findOne(
            { _id: LEGACY_PENDING_APPROVALS_MIGRATION_ID },
            { session },
          )
        ) {
          return { applied: false, timesheetsReset: 0, tasksReset: 0 };
        }

        const now = this.clock.now();
        try {
          await migrations.insertOne(
            { _id: LEGACY_PENDING_APPROVALS_MIGRATION_ID, appliedAt: now },
            { session },
          );
        } catch (error) {
          if (isDuplicateKeyError(error) && !isTransientTransactionError(error)) {
            throw new AlreadyAppliedError();
          }
          throw error;
        }

        const timesheetResult = await db.collection('timesheets').updateMany(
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

        const taskResult = await db.collection('tasks').updateMany(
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

        return {
          applied: true,
          timesheetsReset: timesheetResult.modifiedCount,
          tasksReset: taskResult.modifiedCount,
        };
      });
    } catch (error) {
      if (error instanceof AlreadyAppliedError) {
        return { applied: false, timesheetsReset: 0, tasksReset: 0 };
      }
      throw error;
    }

    if (result.applied) {
      this.logger.log(
        `Applied ${LEGACY_PENDING_APPROVALS_MIGRATION_ID}: timesheetsReset=${result.timesheetsReset}, tasksReset=${result.tasksReset}`,
      );
    }

    return result;
  }
}
