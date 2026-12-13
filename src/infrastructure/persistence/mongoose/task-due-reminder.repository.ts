import type { UnitOfWork } from '@lib-infrastructure/database';
import { INBOX_COLLECTION, type InboxRecord } from '@lib-infrastructure/events';
import type { Connection, Model } from 'mongoose';
import type {
  CommandInboxRecord,
  CommandInboxStore,
  DueReminderRecord,
  DueSoonCandidateTask,
  DueSoonProjectInfo,
  DueSoonTaskReader,
  TaskDueReminderStore,
} from '../../../application/ports/due-reminder.ports';
import { persistenceModel } from './persistence-model';
import { ProjectPersistenceEntity } from './project-persistence.entity';
import { TaskDueReminderPersistenceEntity } from './task-due-reminder-persistence.entity';
import { TaskPersistenceEntity } from './task-persistence.entity';

function toIsoOrNull(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function mapTaskDoc(doc: any): DueSoonCandidateTask {
  return {
    id: String(doc._id),
    projectId: String(doc.projectId),
    number: Number(doc.number),
    title: String(doc.title),
    status: String(doc.status),
    dueDate: typeof doc.dueDate === 'string' ? doc.dueDate : null,
    assigneeId: doc.assigneeId ?? null,
    deletedAt: toIsoOrNull(doc.deletedAt),
    ...(typeof doc.version === 'number' ? { version: doc.version } : {}),
    updatedAt: toIsoOrNull(doc.updatedAt),
  };
}

export class MongoDueSoonTaskReader implements DueSoonTaskReader {
  private readonly tasks: Model<any>;
  private readonly projects: Model<any>;

  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    this.tasks = persistenceModel(connection, TaskPersistenceEntity);
    this.projects = persistenceModel(connection, ProjectPersistenceEntity);
  }

  async findDueBatch(
    dueDate: string,
    limit: number,
    afterTaskId?: string,
  ): Promise<readonly DueSoonCandidateTask[]> {
    const filter: Record<string, unknown> = {
      deletedAt: null,
      dueDate,
      status: { $ne: 'done' },
      ...(afterTaskId !== undefined ? { _id: { $gt: afterTaskId } } : {}),
    };
    const documents = await this.tasks
      .find(filter, {
        _id: 1,
        projectId: 1,
        number: 1,
        title: 1,
        status: 1,
        dueDate: 1,
        assigneeId: 1,
        deletedAt: 1,
        version: 1,
        updatedAt: 1,
      })
      .sort({ _id: 1 })
      .limit(limit)
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();

    return documents.map(mapTaskDoc);
  }

  async findTasksByIds(
    taskIds: readonly string[],
  ): Promise<readonly DueSoonCandidateTask[]> {
    const uniqueIds = [...new Set(taskIds)];
    if (uniqueIds.length === 0) return [];

    const documents = await this.tasks
      .find(
        { _id: { $in: uniqueIds } },
        {
          _id: 1,
          projectId: 1,
          number: 1,
          title: 1,
          status: 1,
          dueDate: 1,
          assigneeId: 1,
          deletedAt: 1,
          version: 1,
          updatedAt: 1,
        },
      )
      .sort({ _id: 1 })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();

    return documents.map(mapTaskDoc);
  }

  async findProjectsByIds(
    projectIds: readonly string[],
  ): Promise<ReadonlyMap<string, DueSoonProjectInfo>> {
    const uniqueIds = [...new Set(projectIds)];
    if (uniqueIds.length === 0) return new Map();

    const documents = await this.projects
      .find(
        { _id: { $in: uniqueIds } },
        {
          _id: 1,
          key: 1,
          name: 1,
          status: 1,
          managerId: 1,
          deletedAt: 1,
          version: 1,
          managerLockSeq: 1,
          writeLockSeq: 1,
        },
      )
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();

    const map = new Map<string, DueSoonProjectInfo>();
    for (const doc of documents as any[]) {
      const id = String(doc._id);
      map.set(id, {
        id,
        key: String(doc.key),
        name: String(doc.name),
        status: String(doc.status),
        managerId: doc.managerId ?? null,
        deletedAt: toIsoOrNull(doc.deletedAt),
        ...(typeof doc.version === 'number' ? { version: doc.version } : {}),
        ...(typeof doc.managerLockSeq === 'number'
          ? { managerLockSeq: doc.managerLockSeq }
          : {}),
        ...(typeof doc.writeLockSeq === 'number'
          ? { writeLockSeq: doc.writeLockSeq }
          : {}),
      });
    }
    return map;
  }

  async lockTaskForReminder(
    task: DueSoonCandidateTask,
    remindedAt: string,
  ): Promise<boolean> {
    const session = this.uow?.currentSession();
    let updatedAtFilter: Record<string, unknown> = {};
    if (task.updatedAt !== undefined) {
      if (task.updatedAt === null) {
        updatedAtFilter = { updatedAt: null };
      } else {
        const parsed = new Date(task.updatedAt);
        updatedAtFilter = Number.isNaN(parsed.getTime())
          ? { updatedAt: task.updatedAt }
          : { updatedAt: { $in: [parsed, task.updatedAt] } };
      }
    }
    const filter: Record<string, unknown> = {
      _id: task.id as never,
      deletedAt: null,
      status: task.status,
      dueDate: task.dueDate,
      assigneeId: task.assigneeId ?? null,
      ...(task.version !== undefined
        ? { version: task.version }
        : { version: { $exists: false } }),
      ...updatedAtFilter,
    };
    const result = await this.tasks.collection.updateOne(
      filter,
      {
        $set: { lastDueReminderAt: new Date(remindedAt) },
        $inc: { dueReminderLockSeq: 1 },
      },
      session ? { session } : undefined,
    );
    return result.matchedCount === 1;
  }

  async lockProjectForReminder(project: DueSoonProjectInfo): Promise<boolean> {
    const session = this.uow?.currentSession();
    const filter: Record<string, unknown> = {
      _id: project.id as never,
      deletedAt: null,
      status: project.status,
      managerId: project.managerId ?? null,
      ...(project.version !== undefined
        ? { version: project.version }
        : { version: { $exists: false } }),
      ...(project.managerLockSeq !== undefined
        ? { managerLockSeq: project.managerLockSeq }
        : { managerLockSeq: { $exists: false } }),
      ...(project.writeLockSeq !== undefined
        ? { writeLockSeq: project.writeLockSeq }
        : { writeLockSeq: { $exists: false } }),
    };
    const result = await this.projects.collection.updateOne(
      filter,
      { $inc: { writeLockSeq: 1 } },
      session ? { session } : undefined,
    );
    return result.matchedCount === 1;
  }
}

export class MongoTaskDueReminderStore implements TaskDueReminderStore {
  private readonly model: Model<any>;

  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    this.model = persistenceModel(connection, TaskDueReminderPersistenceEntity);
  }

  async recordIfAbsent(record: DueReminderRecord): Promise<boolean> {
    const session = this.uow?.currentSession();
    const result = await this.model.collection.updateOne(
      {
        taskId: record.taskId,
        dueDate: record.dueDate,
        daysLeft: record.daysLeft,
      },
      {
        $setOnInsert: {
          _id: record.id as never,
          taskId: record.taskId,
          dueDate: record.dueDate,
          daysLeft: record.daysLeft,
          runId: record.runId,
          remindedAt: new Date(record.remindedAt),
        },
      },
      {
        upsert: true,
        ...(session ? { session } : {}),
      },
    );
    return result.upsertedCount === 1;
  }
}

export class MongoCommandInboxStore implements CommandInboxStore {
  constructor(private readonly connection: Connection) {}

  private collection() {
    const db = this.connection.db;
    if (!db) {
      throw new Error(
        'Database connection is not available for event_inbox operations',
      );
    }
    return db.collection<InboxRecord>(INBOX_COLLECTION);
  }

  async has(consumer: string, eventId: string): Promise<boolean> {
    const doc = await this.collection().findOne(
      { _id: `${consumer}:${eventId}` },
      { projection: { _id: 1 } },
    );
    return doc !== null;
  }

  async markProcessed(record: CommandInboxRecord): Promise<void> {
    const id = `${record.consumer}:${record.eventId}`;
    await this.collection().updateOne(
      { _id: id },
      {
        $setOnInsert: {
          _id: id,
          consumer: record.consumer,
          eventId: record.eventId,
          routingKey: record.routingKey,
          version: record.version,
          source: record.source,
          processedAt: new Date(record.processedAt),
        },
      },
      { upsert: true },
    );
  }
}
