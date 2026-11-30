import { Schema, type Connection, type Model } from 'mongoose';
import type {
  Page,
  TaskFilter,
  TaskRepository,
} from '../../../application/ports/resource.ports';
import type { Task } from '../../../domain/task/task';
import { escapeRegex, fromDocument, toDocument } from './persistence-mapper';
const taskSchema = new Schema(
  {
    _id: String,
    projectId: String,
    number: Number,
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
    idempotencyKey: String,
    createdAt: Date,
    updatedAt: Date,
    version: Number,
    deletedAt: Date,
  },
  { collection: 'tasks', versionKey: false },
);
taskSchema.index({ projectId: 1, number: 1 }, { unique: true });
taskSchema.index({ projectId: 1, status: 1 });
taskSchema.index({ assigneeId: 1, status: 1 });
taskSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);
const counterSchema = new Schema(
  { _id: String, seq: { type: Number, default: 0 } },
  { collection: 'task_counters', versionKey: false },
);
export class MongoTaskRepository implements TaskRepository {
  private readonly model: Model<any>;
  private readonly counter: Model<any>;
  constructor(connection: Connection) {
    this.model =
      connection.models.ResourceTask ??
      connection.model('ResourceTask', taskSchema);
    this.counter =
      connection.models.ResourceTaskCounter ??
      connection.model('ResourceTaskCounter', counterSchema);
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
      .lean()
      .exec();
    return document ? fromDocument<Task>(document) : null;
  }
  async findByIdempotency(actorId: string, key: string): Promise<Task | null> {
    const document = await this.model
      .findOne({ createdBy: actorId, idempotencyKey: key })
      .lean()
      .exec();
    return document ? fromDocument<Task>(document) : null;
  }
  async list(filter: TaskFilter): Promise<Page<Task>> {
    const query: Record<string, unknown> = { deletedAt: null };
    if (filter.projectId) query.projectId = filter.projectId;
    if (filter.projectIds) query.projectId = { $in: filter.projectIds };
    if (filter.status) query.status = filter.status;
    if (filter.assigneeId) query.assigneeId = filter.assigneeId;
    if (filter.priority) query.priority = filter.priority;
    if (filter.search)
      query.title = { $regex: escapeRegex(filter.search), $options: 'i' };
    const [items, total] = await Promise.all([
      this.model
        .find(query)
        .sort({ number: -1, _id: 1 })
        .skip((filter.page - 1) * filter.limit)
        .limit(filter.limit)
        .lean()
        .exec(),
      this.model.countDocuments(query).exec(),
    ]);
    return {
      items: items.map((item) => fromDocument<Task>(item)),
      total,
      page: filter.page,
      limit: filter.limit,
    };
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
    await this.model.create(toDocument(task));
  }
  async save(task: Task, expectedVersion: number): Promise<boolean> {
    const result = await this.model
      .replaceOne(
        { _id: task.id, version: expectedVersion, deletedAt: null },
        toDocument(task),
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
      )
      .exec();
    return result.modifiedCount;
  }
}
