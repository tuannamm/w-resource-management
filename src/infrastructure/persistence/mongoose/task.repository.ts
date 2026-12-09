import type { UnitOfWork } from '@lib-infrastructure/database';
import { Schema, type Connection, type Model } from 'mongoose';
import type { TaskRepository } from '../../../application/ports/resource.ports';
import type { Task } from '../../../domain/task/task';
import { fromDocument, toDocument } from './persistence-mapper';

const taskSchema = new Schema(
  {
    _id: String,
    projectId: String,
    number: { type: Number, required: true },
    title: String,
    description: String,
    status: String,
    priority: String,
    assigneeId: { type: String, default: null },
    reporterId: String,
    dueDate: String,
    estimateMinutes: Number,
    labels: [String],
    createdBy: String,
    reviewedBy: String,
    reviewedAt: Date,
    reviewNote: String,
    idempotencyKey: String,
    createdAt: { type: Date, required: true },
    updatedAt: Date,
    version: Number,
    deletedAt: Date,
  },
  { collection: 'tasks', versionKey: false },
);

const activeOnly = { partialFilterExpression: { deletedAt: null } } as const;

taskSchema.index({ projectId: 1, number: 1 }, { unique: true });
taskSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);
taskSchema.index({ projectId: 1, assigneeId: 1, status: 1 }, activeOnly);

const counterSchema = new Schema(
  { _id: String, seq: { type: Number, default: 0 } },
  { collection: 'task_counters', versionKey: false },
);

export class MongoTaskRepository implements TaskRepository {
  private readonly model: Model<any>;
  private readonly counter: Model<any>;
  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    this.model =
      connection.models.ResourceTask ??
      connection.model('ResourceTask', taskSchema);
    this.counter =
      connection.models.ResourceTaskCounter ??
      connection.model('ResourceTaskCounter', counterSchema);
  }
  getModel(): Model<any> {
    return this.model;
  }
  // See MongoProjectRepository.ensureIndexes: init() is a no-op when autoIndex is off.
  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.model.createIndexes(),
      this.counter.createIndexes(),
    ]);
  }
  async find(id: string): Promise<Task | null> {
    const document = await this.model
      .findOne({ _id: id, deletedAt: null })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document ? fromDocument<Task>(document) : null;
  }
  async findByIdempotency(actorId: string, key: string): Promise<Task | null> {
    const document = await this.model
      .findOne({ createdBy: actorId, idempotencyKey: key })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document ? fromDocument<Task>(document) : null;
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
      await this.model.create([toDocument(task)], { session });
      return;
    }
    await this.model.create(toDocument(task));
  }
  async save(task: Task, expectedVersion: number): Promise<boolean> {
    const result = await this.model
      .replaceOne(
        { _id: task.id, version: expectedVersion, deletedAt: null },
        toDocument(task),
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
