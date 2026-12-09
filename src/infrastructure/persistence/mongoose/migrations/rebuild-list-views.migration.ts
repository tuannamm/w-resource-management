import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { DatabaseConnection } from '@lib-infrastructure/database';
import {
  LIST_VIEWS_REBUILD_MIGRATION_ID,
  ListViewsRebuilder,
  RebuildLeaseUnavailableError,
} from '../list-views/list-views.rebuilder';
import {
  RESOURCE_MIGRATIONS_COLLECTION,
  type MigrationClock,
} from './reset-legacy-pending-approvals.migration';

export { LIST_VIEWS_REBUILD_MIGRATION_ID };

export interface RebuildListViewsMigrationResult {
  readonly applied: boolean;
  readonly projectsRebuilt: number;
  readonly tasksRebuilt: number;
}

/**
 * One-time startup migration for RV2: builds `project_list_view` and
 * `task_list_view` from existing source collections using chunked guarded upserts
 * coordinated by a non-transactional lease so secondary instances skip cleanly
 * and continue serving without crashing.
 */
@Injectable()
export class RebuildListViewsMigration implements OnModuleInit {
  private readonly logger = new Logger(RebuildListViewsMigration.name);

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly rebuilder: ListViewsRebuilder,
    private readonly clock: MigrationClock = { now: () => new Date() },
    private readonly prerequisite?: { run(): Promise<unknown> },
  ) {}

  async onModuleInit(): Promise<void> {
    await this.run();
  }

  async run(): Promise<RebuildListViewsMigrationResult> {
    if (this.prerequisite) {
      await this.prerequisite.run();
    }

    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }

    await this.rebuilder.ensureReady();

    const migrations = db.collection<{
      _id: string;
      appliedAt: Date;
      lastRebuiltAt?: Date;
    }>(RESOURCE_MIGRATIONS_COLLECTION);
    if (await migrations.findOne({ _id: LIST_VIEWS_REBUILD_MIGRATION_ID })) {
      return { applied: false, projectsRebuilt: 0, tasksRebuilt: 0 };
    }

    const acquired = await this.rebuilder.acquireLease();
    if (!acquired) {
      this.logger.log(
        `Skipping ${LIST_VIEWS_REBUILD_MIGRATION_ID}; another instance holds the rebuild lease`,
      );
      return { applied: false, projectsRebuilt: 0, tasksRebuilt: 0 };
    }

    try {
      if (await migrations.findOne({ _id: LIST_VIEWS_REBUILD_MIGRATION_ID })) {
        return { applied: false, projectsRebuilt: 0, tasksRebuilt: 0 };
      }

      const rebuilt = await this.rebuilder.rebuildChunked(() =>
        this.rebuilder.renewLease(),
      );
      const now = this.clock.now();
      await migrations.updateOne(
        { _id: LIST_VIEWS_REBUILD_MIGRATION_ID },
        {
          $setOnInsert: { appliedAt: now },
          $set: { lastRebuiltAt: now },
        },
        { upsert: true },
      );

      this.logger.log(
        `Applied ${LIST_VIEWS_REBUILD_MIGRATION_ID}: projectsRebuilt=${rebuilt.projectsRebuilt}, tasksRebuilt=${rebuilt.tasksRebuilt}`,
      );

      return {
        applied: true,
        projectsRebuilt: rebuilt.projectsRebuilt,
        tasksRebuilt: rebuilt.tasksRebuilt,
      };
    } catch (error) {
      if (error instanceof RebuildLeaseUnavailableError) {
        this.logger.warn(
          `Aborted ${LIST_VIEWS_REBUILD_MIGRATION_ID} after losing rebuild lease; continuing startup`,
        );
        return { applied: false, projectsRebuilt: 0, tasksRebuilt: 0 };
      }
      throw error;
    } finally {
      await this.rebuilder.releaseLease();
    }
  }
}
