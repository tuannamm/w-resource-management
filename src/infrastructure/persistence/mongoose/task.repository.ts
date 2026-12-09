import type { UnitOfWork } from '@lib-infrastructure/database';
import { MAX_FLAT_OR_BRANCHES, paginate } from '@lib-infrastructure/database';
import { Schema, type Connection, type Model } from 'mongoose';
import type {
  Page,
  TaskFilter,
  TaskRepository,
} from '../../../application/ports/resource.ports';
import { taskListSpec } from '../../../bootstrap/list-specs';
import type { Task } from '../../../domain/task/task';
import { escapeRegex, fromDocument, toDocument } from './persistence-mapper';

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
// Keyset pagination indexes: { ...equalityFilters, sortField: 1, _id: 1 }
taskSchema.index({ projectId: 1, number: 1, _id: 1 }, activeOnly);
taskSchema.index({ projectId: 1, createdAt: 1, _id: 1 }, activeOnly);
taskSchema.index({ projectId: 1, status: 1, number: 1, _id: 1 }, activeOnly);
taskSchema.index({ projectId: 1, status: 1, createdAt: 1, _id: 1 }, activeOnly);
// Assignee-leading indexes back GET /me/tasks when the caller belongs to >32 projects
// (using projectId: {$in} without $or so MongoDB never falls back to an in-memory SORT).
taskSchema.index({ assigneeId: 1, number: 1, _id: 1 }, activeOnly);
taskSchema.index({ assigneeId: 1, createdAt: 1, _id: 1 }, activeOnly);
taskSchema.index({ assigneeId: 1, status: 1, number: 1, _id: 1 }, activeOnly);
taskSchema.index({ assigneeId: 1, status: 1, createdAt: 1, _id: 1 }, activeOnly);
// Including projectId after assigneeId (+ optional status) lets GET /me/tasks expand
// <=32 visible projectIds into flat $or SORT_MERGE branches without scanning historical
// done tasks from projects the caller no longer belongs to.
taskSchema.index({ assigneeId: 1, projectId: 1, number: 1, _id: 1 }, activeOnly);
taskSchema.index(
  { assigneeId: 1, projectId: 1, createdAt: 1, _id: 1 },
  activeOnly,
);
taskSchema.index(
  { assigneeId: 1, status: 1, projectId: 1, number: 1, _id: 1 },
  activeOnly,
);
taskSchema.index(
  { assigneeId: 1, status: 1, projectId: 1, createdAt: 1, _id: 1 },
  activeOnly,
);

// Each project branch expands into 2 seek branches (strict + tie), so cap $or at half of MAX_FLAT_OR_BRANCHES.
const MAX_ME_TASK_OR_PROJECTS = Math.floor(MAX_FLAT_OR_BRANCHES / 2);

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
  async list(filter: TaskFilter): Promise<Page<Task>> {
    const baseScope: Record<string, unknown> = { deletedAt: null };
    const userFilter: Record<string, unknown> = filter.status
      ? { status: filter.status }
      : {};
    let routeScope: Record<string, unknown>;

    if ('projectId' in filter.scope) {
      baseScope.projectId = filter.scope.projectId;
      // Bind caller-selected path projectId into filterHash (D9) while keeping it in baseScope for anchor isolation.
      routeScope = { route: 'project-tasks', projectId: filter.scope.projectId };
      if (filter.assigneeId) userFilter.assigneeId = filter.assigneeId;
      if (filter.priority) userFilter.priority = filter.priority;
      if (filter.search) {
        userFilter.title = {
          $regex: escapeRegex(filter.search),
          $options: 'i',
        };
      }
    } else {
      // GET /me/tasks: server-enforced scope (assigneeId + visible projectIds) stays strictly in baseScope (never hashed).
      routeScope = { route: 'my-tasks' };
      baseScope.assigneeId = filter.scope.assigneeId;
      const projectIds = [...new Set(filter.scope.projectIds)];
      if (projectIds.length === 0) {
        // Short-circuit empty visibility while still letting paginate() validate request/cursor.
        baseScope._id = { $in: [] };
      } else if (projectIds.length === 1) {
        baseScope.projectId = projectIds[0];
      } else if (projectIds.length <= MAX_ME_TASK_OR_PROJECTS) {
        baseScope.$or = projectIds.map((projectId) => ({ projectId }));
      } else {
        // >32 projects: avoid nested $or by using $in backed by { assigneeId, [status,] field, _id }.
        baseScope.projectId = { $in: projectIds };
      }
    }

    return paginate<Task>(this.model, {
      spec: taskListSpec,
      request: {
        sort: filter.sort,
        order: filter.order,
        limit: filter.limit,
        cursor: filter.cursor,
        anchor: filter.anchor,
      },
      baseScope,
      filter: userFilter,
      routeScope,
      map: (item) => fromDocument<Task>(item),
    });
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
