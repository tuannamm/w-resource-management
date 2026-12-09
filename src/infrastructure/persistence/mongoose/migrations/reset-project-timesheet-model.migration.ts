import { Injectable, Logger } from '@nestjs/common';
import type { DatabaseConnection, UnitOfWork } from '@lib-infrastructure/database';
import {
  RESOURCE_MIGRATIONS_COLLECTION,
  type MigrationClock,
} from './reset-legacy-pending-approvals.migration';

export const PROJECT_TIMESHEET_MODEL_MIGRATION_ID =
  '2026-12-reset-project-timesheet-model';

/** BT-D10: every collection holding data of the old per-user timesheet model. */
export const PROJECT_TIMESHEET_WIPED_COLLECTIONS = [
  'projects',
  'tasks',
  'task_counters',
  'time_entries',
  'timesheets',
  'budget_reservations',
  'project_list_view',
  'task_list_view',
] as const;

export interface ProjectTimesheetModelMigrationResult {
  readonly applied: boolean;
  readonly deleted: Readonly<Record<string, number>>;
  readonly droppedIndexes: readonly string[];
}

class AlreadyAppliedError extends Error {}

function isDuplicateKeyError(error: unknown): boolean {
  const candidate = error as { code?: unknown } | null;
  return candidate?.code === 11000;
}

function isMissingIndexOrNamespace(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 26 || code === 27;
}

function isLegacyTimesheetIndex(index: {
  name?: string;
  key?: Record<string, unknown>;
}): boolean {
  if (!index.name || index.name === '_id_') return false;
  const keys = Object.keys(index.key ?? {});
  return keys.includes('userId') || !keys.includes('projectId');
}

/**
 * One-time startup migration (marker document): drops obsolete legacy
 * per-user timesheet/entry indexes (outside transactions, rerunnable) and
 * deletes all projects, tasks, members (embedded in projects), time entries,
 * timesheets, budget reservations and list-view rows in one transaction.
 * Execution order vs index creation is controlled by `ResourceStartupBootstrap`.
 */
@Injectable()
export class ResetProjectTimesheetModelMigration {
  private readonly logger = new Logger(ResetProjectTimesheetModelMigration.name);

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly uow: Pick<UnitOfWork, 'run' | 'currentSession'>,
    private readonly clock: MigrationClock = { now: () => new Date() },
  ) {}

  private async dropObsoleteLegacyIndexes(): Promise<string[]> {
    const db = this.connection.db!;
    const dropped: string[] = [];

    const timesheets = db.collection('timesheets');
    const sheetIndexes = await timesheets
      .indexes()
      .catch((error: unknown) => {
        if (isMissingIndexOrNamespace(error)) return [];
        throw error;
      });
    for (const index of sheetIndexes) {
      if (!isLegacyTimesheetIndex(index) || !index.name) continue;
      try {
        await timesheets.dropIndex(index.name);
        dropped.push(`timesheets.${index.name}`);
      } catch (error) {
        if (!isMissingIndexOrNamespace(error)) throw error;
      }
    }

    const entries = db.collection('time_entries');
    try {
      await entries.dropIndex('userId_1_weekStart_1');
      dropped.push('time_entries.userId_1_weekStart_1');
    } catch (error) {
      if (!isMissingIndexOrNamespace(error)) throw error;
    }

    if (dropped.length > 0) {
      this.logger.log(
        `Dropped obsolete legacy indexes: ${dropped.join(', ')}`,
      );
    }
    return dropped;
  }

  async run(): Promise<ProjectTimesheetModelMigrationResult> {
    const db = this.connection.db;
    if (!db) throw new Error('Database connection is not ready');

    // Always drop legacy indexes outside transactions first (rerunnable & DDL-safe)
    // before new unique project/week indexes are built.
    const droppedIndexes = await this.dropObsoleteLegacyIndexes();

    const migrations = db.collection<{ _id: string; appliedAt: Date }>(
      RESOURCE_MIGRATIONS_COLLECTION,
    );
    if (await migrations.findOne({ _id: PROJECT_TIMESHEET_MODEL_MIGRATION_ID }))
      return { applied: false, deleted: {}, droppedIndexes };

    // Collections must exist before a transaction touches them.
    for (const name of [
      RESOURCE_MIGRATIONS_COLLECTION,
      ...PROJECT_TIMESHEET_WIPED_COLLECTIONS,
    ]) {
      await db.createCollection(name).catch((error: unknown) => {
        if ((error as { code?: number })?.code !== 48) throw error;
      });
    }

    try {
      const result = await this.uow.run(async () => {
        const session = this.uow.currentSession();
        if (
          await migrations.findOne(
            { _id: PROJECT_TIMESHEET_MODEL_MIGRATION_ID },
            { session },
          )
        )
          throw new AlreadyAppliedError();
        try {
          await migrations.insertOne(
            {
              _id: PROJECT_TIMESHEET_MODEL_MIGRATION_ID,
              appliedAt: this.clock.now(),
            },
            { session },
          );
        } catch (error) {
          if (isDuplicateKeyError(error)) throw new AlreadyAppliedError();
          throw error;
        }
        const deleted: Record<string, number> = {};
        for (const name of PROJECT_TIMESHEET_WIPED_COLLECTIONS) {
          const res = await db.collection(name).deleteMany({}, { session });
          deleted[name] = res.deletedCount;
        }
        return { applied: true, deleted, droppedIndexes };
      });
      this.logger.log(
        `Applied ${PROJECT_TIMESHEET_MODEL_MIGRATION_ID}: ${JSON.stringify(result.deleted)}`,
      );
      return result;
    } catch (error) {
      if (error instanceof AlreadyAppliedError)
        return { applied: false, deleted: {}, droppedIndexes };
      throw error;
    }
  }
}
