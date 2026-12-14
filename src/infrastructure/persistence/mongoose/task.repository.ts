import {
  TaskPersistenceEntity,
  TaskCounterPersistenceEntity,
} from './task-persistence.entity';
import { persistenceModel } from './persistence-model';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { type Connection, type Model } from 'mongoose';
import type { TaskRepository } from '../../../application/ports/resource.ports';
import type { Task } from '../../../domain/task/task';
import { TaskMapper } from './persistence-mapper';

export class MongoTaskRepository implements TaskRepository {
  private readonly model: Model<any>;
  private readonly counter: Model<any>;
  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    this.model = persistenceModel(connection, TaskPersistenceEntity);
    this.counter = persistenceModel(connection, TaskCounterPersistenceEntity);
  }
  getModel(): Model<any> {
    return this.model;
  }
  async find(id: string): Promise<Task | null> {
    const document = await this.model
      .findOne({ _id: id, deletedAt: null })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document ? TaskMapper.toDomain(document) : null;
  }
  async findMany(ids: readonly string[]): Promise<Task[]> {
    if (!ids.length) return [];
    const documents = await this.model
      .find({ _id: { $in: [...ids] }, deletedAt: null })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return documents.map(TaskMapper.toDomain);
  }
  async findByIdempotency(actorId: string, key: string): Promise<Task | null> {
    const document = await this.model
      .findOne({ createdBy: actorId, idempotencyKey: key })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document ? TaskMapper.toDomain(document) : null;
  }
  async nextNumber(projectId: string): Promise<number> {
    const result = await this.counter
      .findOneAndUpdate(
        { _id: projectId },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: false },
      )
      .lean()
      .exec();
    return result.seq;
  }
  async create(task: Task): Promise<void> {
    const session = this.uow?.currentSession();
    if (session) {
      await this.model.create([TaskMapper.toPersistence(task)], { session });
      return;
    }
    await this.model.create(TaskMapper.toPersistence(task));
  }
  async save(task: Task, expectedVersion: number): Promise<boolean> {
    const result = await this.model
      .replaceOne(
        { _id: task.id, version: expectedVersion, deletedAt: null },
        TaskMapper.toPersistence(task),
        { session: this.uow?.currentSession() },
      )
      .exec();
    return result.modifiedCount === 1;
  }
  async countOpen(projectId: string, assigneeId: string): Promise<number> {
    return this.model
      .countDocuments({
        projectId,
        assigneeId,
        status: { $ne: 'done' },
        deletedAt: null,
      })
      .session(this.uow?.currentSession() ?? null)
      .exec();
  }
  async findOpen(projectId: string, assigneeId: string): Promise<Task[]> {
    const documents = await this.model
      .find({
        projectId,
        assigneeId,
        status: { $ne: 'done' },
        deletedAt: null,
      })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return documents.map(TaskMapper.toDomain);
  }
  async reassignOpen(
    projectId: string,
    assigneeId: string,
    newAssigneeId: string,
    now: string,
  ): Promise<number> {
    const result = await this.model
      .updateMany(
        { projectId, assigneeId, status: { $ne: 'done' }, deletedAt: null },
        {
          $set: { assigneeId: newAssigneeId, updatedAt: now },
          $inc: { version: 1 },
        },
        { session: this.uow?.currentSession() },
      )
      .exec();
    return result.modifiedCount;
  }
}
