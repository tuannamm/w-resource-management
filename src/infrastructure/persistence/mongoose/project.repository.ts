import type { UnitOfWork } from '@lib-infrastructure/database';
import { paginate } from '@lib-infrastructure/database';
import { Schema, type Connection, type Model } from 'mongoose';
import type {
  Page,
  ProjectFilter,
  ProjectRepository,
  ProjectTaskLockExpectation,
} from '../../../application/ports/resource.ports';
import {
  PROJECT_NAME_COLLATION,
  projectListSpec,
} from '../../../bootstrap/list-specs';
import type { Project } from '../../../domain/project/project';
import { escapeRegex, fromDocument, toDocument } from './persistence-mapper';

const memberSchema = new Schema(
  {
    userId: { type: String, required: true },
    addedBy: { type: String, required: true },
    addedAt: { type: Date, required: true },
    idempotencyKey: String,
  },
  { _id: false },
);
const projectSchema = new Schema(
  {
    _id: String,
    key: { type: String, required: true },
    name: { type: String, required: true },
    description: String,
    status: String,
    managerId: String,
    approvalRevision: { type: Number, min: 0 },
    managerAssignedBy: String,
    managerAssignedAt: Date,
    members: [memberSchema],
    startDate: String,
    endDate: String,
    createdBy: String,
    idempotencyKey: String,
    createdAt: { type: Date, required: true },
    updatedAt: Date,
    version: Number,
    deletedAt: Date,
  },
  { collection: 'projects', versionKey: false },
);

const activeOnly = { partialFilterExpression: { deletedAt: null } } as const;
const activeVi = {
  ...activeOnly,
  collation: PROJECT_NAME_COLLATION,
} as const;

projectSchema.index({ key: 1 }, { unique: true });
projectSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);
// Keyset pagination indexes: { ...equalityFilters, sortField: 1, _id: 1 }
projectSchema.index({ createdAt: 1, _id: 1 }, activeOnly);
projectSchema.index({ name: 1, _id: 1 }, activeVi);
projectSchema.index({ key: 1, _id: 1 }, activeOnly);

projectSchema.index({ status: 1, createdAt: 1, _id: 1 }, activeOnly);
projectSchema.index({ status: 1, name: 1, _id: 1 }, activeVi);
projectSchema.index({ status: 1, key: 1, _id: 1 }, activeOnly);

projectSchema.index({ managerId: 1, createdAt: 1, _id: 1 }, activeOnly);
projectSchema.index({ 'members.userId': 1, createdAt: 1, _id: 1 }, activeOnly);
projectSchema.index({ managerId: 1, name: 1, _id: 1 }, activeVi);
projectSchema.index({ 'members.userId': 1, name: 1, _id: 1 }, activeVi);
projectSchema.index({ managerId: 1, key: 1, _id: 1 }, activeOnly);
projectSchema.index({ 'members.userId': 1, key: 1, _id: 1 }, activeOnly);

projectSchema.index(
  { managerId: 1, status: 1, createdAt: 1, _id: 1 },
  activeOnly,
);
projectSchema.index(
  { 'members.userId': 1, status: 1, createdAt: 1, _id: 1 },
  activeOnly,
);
projectSchema.index({ managerId: 1, status: 1, name: 1, _id: 1 }, activeVi);
projectSchema.index(
  { 'members.userId': 1, status: 1, name: 1, _id: 1 },
  activeVi,
);
projectSchema.index({ managerId: 1, status: 1, key: 1, _id: 1 }, activeOnly);
projectSchema.index(
  { 'members.userId': 1, status: 1, key: 1, _id: 1 },
  activeOnly,
);

export class MongoProjectRepository implements ProjectRepository {
  private readonly model: Model<any>;
  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    this.model =
      connection.models.ResourceProject ??
      connection.model('ResourceProject', projectSchema);
  }
  getModel(): Model<any> {
    return this.model;
  }
  // DatabaseModule defaults to autoIndex:false, so Model.init() builds NO indexes.
  // Create them explicitly; the unique ones (key, idempotency) are business rules.
  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }
  async find(id: string): Promise<Project | null> {
    const document = await this.model
      .findOne({ _id: id, deletedAt: null })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document ? fromDocument<Project>(document) : null;
  }
  async findByIdempotency(
    actorId: string,
    key: string,
  ): Promise<Project | null> {
    const document = await this.model
      .findOne({ createdBy: actorId, idempotencyKey: key })
      .lean()
      .exec();
    return document ? fromDocument<Project>(document) : null;
  }
  async list(filter: ProjectFilter): Promise<Page<Project>> {
    const baseScope: Record<string, unknown> = {
      deletedAt: null,
      ...(filter.participantId
        ? {
            $or: [
              { managerId: filter.participantId },
              { 'members.userId': filter.participantId },
            ],
          }
        : {}),
    };
    const userFilter: Record<string, unknown> = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.search
        ? {
            $or: [
              { key: { $regex: escapeRegex(filter.search), $options: 'i' } },
              { name: { $regex: escapeRegex(filter.search), $options: 'i' } },
            ],
          }
        : {}),
    };
    return paginate<Project>(this.model, {
      spec: projectListSpec,
      request: {
        sort: filter.sort,
        order: filter.order,
        limit: filter.limit,
        cursor: filter.cursor,
        anchor: filter.anchor,
      },
      baseScope,
      filter: userFilter,
      map: (item) => fromDocument<Project>(item),
    });
  }
  async create(project: Project): Promise<void> {
    await this.model.create(toDocument(project));
  }
  async save(project: Project, expectedVersion: number): Promise<boolean> {
    const result = await this.model
      .replaceOne(
        {
          _id: project.id,
          version: expectedVersion,
          deletedAt: null,
          approvalRevision: project.approvalRevision ?? { $exists: false },
        },
        toDocument(project),
        { session: this.uow?.currentSession() },
      )
      .exec();
    return result.modifiedCount === 1;
  }
  async nextApprovalRevision(projectId: string): Promise<number> {
    const session = this.uow?.currentSession();
    if (!session) throw new Error('Approval revision requires a transaction');
    const project = await this.model
      .findOneAndUpdate(
        { _id: projectId, deletedAt: null, status: 'active' },
        { $inc: { approvalRevision: 1 } },
        { returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!project)
      throw new Error('Project missing while allocating approval revision');
    return project.approvalRevision as number;
  }
  async lockManager(
    projectId: string,
    expectedManagerId: string,
  ): Promise<boolean> {
    const session = this.uow?.currentSession();
    const result = await this.model.collection.updateOne(
      {
        _id: projectId as any,
        deletedAt: null,
        status: 'active',
        managerId: expectedManagerId,
      },
      { $inc: { managerLockSeq: 1 } },
      session ? { session } : undefined,
    );
    return result.matchedCount === 1;
  }
  async lockActiveForTask(
    projectId: string,
    expectation: ProjectTaskLockExpectation,
  ): Promise<boolean> {
    const session = this.uow?.currentSession();
    const filter: Record<string, unknown> = {
      _id: projectId as any,
      deletedAt: null,
      status: 'active',
      version: expectation.expectedVersion,
    };
    if (expectation.assigneeId) {
      filter.$or = [
        { managerId: expectation.assigneeId },
        { 'members.userId': expectation.assigneeId },
      ];
    }
    const result = await this.model.collection.updateOne(
      filter,
      { $inc: { taskLockSeq: 1 } },
      session ? { session } : undefined,
    );
    return result.matchedCount === 1;
  }
}
