import type { UnitOfWork } from '@lib-infrastructure/database';
import { Schema, type Connection, type Model } from 'mongoose';
import type {
  ProjectRepository,
  ProjectTaskLockExpectation,
} from '../../../application/ports/resource.ports';
import type { Project } from '../../../domain/project/project';
import { fromDocument, toDocument } from './persistence-mapper';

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
    budgetMinutes: { type: Number, min: 1 },
    consumedMinutes: { type: Number, min: 0 },
    reservedMinutes: { type: Number, min: 0 },
    createdBy: String,
    idempotencyKey: String,
    createdAt: { type: Date, required: true },
    updatedAt: Date,
    version: Number,
    deletedAt: Date,
  },
  { collection: 'projects', versionKey: false },
);

projectSchema.index({ key: 1 }, { unique: true });
projectSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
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
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document ? fromDocument<Project>(document) : null;
  }
  async create(project: Project): Promise<void> {
    const session = this.uow?.currentSession();
    if (session) {
      await this.model.create([toDocument(project)], { session });
      return;
    }
    await this.model.create(toDocument(project));
  }
  async save(project: Project, expectedVersion: number): Promise<boolean> {
    // Budget counters are moved atomically by the budget repository; a full
    // replace from a stale read must never overwrite them.
    const {
      consumedMinutes: _consumed,
      reservedMinutes: _reserved,
      ...fields
    } = toDocument(project) as Record<string, unknown>;
    // Cast through the schema so dates are stored as dates, as replaceOne did.
    const casted = new this.model(fields).toObject({ depopulate: true });
    const result = await this.model.collection.updateOne(
      {
        _id: project.id as never,
        version: expectedVersion,
        deletedAt: null,
        approvalRevision: project.approvalRevision ?? { $exists: false },
      },
      [
        {
          $replaceWith: {
            $mergeObjects: [
              { $literal: casted },
              {
                consumedMinutes: '$consumedMinutes',
                reservedMinutes: '$reservedMinutes',
              },
            ],
          },
        },
      ],
      { session: this.uow?.currentSession() },
    );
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
