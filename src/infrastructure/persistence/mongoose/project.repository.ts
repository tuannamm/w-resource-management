import { ProjectPersistenceEntity } from './project-persistence.entity';
import { persistenceModel } from './persistence-model';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { type Connection, type Model } from 'mongoose';
import type {
  ProjectRepository,
  ProjectTaskLockExpectation,
} from '../../../application/ports/resource.ports';
import type { Project } from '../../../domain/project/project';
import { ProjectMapper } from './persistence-mapper';

export class MongoProjectRepository implements ProjectRepository {
  private readonly model: Model<any>;
  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    this.model = persistenceModel(connection, ProjectPersistenceEntity);
  }
  getModel(): Model<any> {
    return this.model;
  }
  async find(id: string): Promise<Project | null> {
    const document = await this.model
      .findOne({ _id: id, deletedAt: null })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document ? ProjectMapper.toDomain(document) : null;
  }
  async findMany(ids: readonly string[]): Promise<Project[]> {
    if (!ids.length) return [];
    const documents = await this.model
      .find({ _id: { $in: [...ids] }, deletedAt: null })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return documents.map(ProjectMapper.toDomain);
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
    return document ? ProjectMapper.toDomain(document) : null;
  }
  async create(project: Project): Promise<void> {
    const session = this.uow?.currentSession();
    if (session) {
      await this.model.create([ProjectMapper.toPersistence(project)], {
        session,
      });
      return;
    }
    await this.model.create(ProjectMapper.toPersistence(project));
  }
  async save(project: Project, expectedVersion: number): Promise<boolean> {
    // Budget counters are moved atomically by the budget repository; a full
    // replace from a stale read must never overwrite them.
    const {
      consumedMinutes: _consumed,
      reservedMinutes: _reserved,
      ...fields
    } = ProjectMapper.toPersistence(project) as Record<string, unknown>;
    // Cast through the schema so dates are stored as dates, as replaceOne did.
    const casted = new this.model(fields).toObject({ depopulate: true });
    const result = await this.model.collection.updateOne(
      {
        _id: project.id as never,
        version: expectedVersion,
        status: project.persistedStatus,
        deletedAt: null,
        approvalRevision: project.approvalRevision ?? { $exists: false },
        taskLockSeq: project.lockSnapshot.taskLockSeq ?? { $exists: false },
        managerLockSeq: project.lockSnapshot.managerLockSeq ?? {
          $exists: false,
        },
        writeLockSeq: project.lockSnapshot.writeLockSeq ?? { $exists: false },
      },
      [
        {
          $replaceWith: {
            $mergeObjects: [
              { $literal: casted },
              {
                consumedMinutes: '$consumedMinutes',
                reservedMinutes: '$reservedMinutes',
                taskLockSeq: '$taskLockSeq',
                managerLockSeq: '$managerLockSeq',
                writeLockSeq: '$writeLockSeq',
                budgetSeq: '$budgetSeq',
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
