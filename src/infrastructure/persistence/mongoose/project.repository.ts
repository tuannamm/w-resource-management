import { Schema, type Connection, type Model } from 'mongoose';
import type {
  Page,
  ProjectFilter,
  ProjectRepository,
} from '../../../application/ports/resource.ports';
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
    name: String,
    description: String,
    status: String,
    managerId: String,
    managerAssignedBy: String,
    managerAssignedAt: Date,
    members: [memberSchema],
    startDate: String,
    endDate: String,
    createdBy: String,
    idempotencyKey: String,
    createdAt: Date,
    updatedAt: Date,
    version: Number,
    deletedAt: Date,
  },
  { collection: 'projects', versionKey: false },
);
projectSchema.index({ key: 1 }, { unique: true });
projectSchema.index({ 'members.userId': 1 });
projectSchema.index({ managerId: 1 });
projectSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);
export class MongoProjectRepository implements ProjectRepository {
  private readonly model: Model<any>;
  constructor(connection: Connection) {
    this.model =
      connection.models.ResourceProject ??
      connection.model('ResourceProject', projectSchema);
  }
  // DatabaseModule defaults to autoIndex:false, so Model.init() builds NO indexes.
  // Create them explicitly; the unique ones (key, idempotency) are business rules.
  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }
  async find(id: string): Promise<Project | null> {
    const document = await this.model
      .findOne({ _id: id, deletedAt: null })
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
    const query: Record<string, unknown> = { deletedAt: null };
    if (filter.participantId)
      query.$or = [
        { managerId: filter.participantId },
        { 'members.userId': filter.participantId },
      ];
    if (filter.status) query.status = filter.status;
    if (filter.search)
      query.$and = [
        {
          $or: [
            { key: { $regex: escapeRegex(filter.search), $options: 'i' } },
            { name: { $regex: escapeRegex(filter.search), $options: 'i' } },
          ],
        },
      ];
    const [items, total] = await Promise.all([
      this.model
        .find(query)
        .sort({ createdAt: -1, _id: 1 })
        .skip((filter.page - 1) * filter.limit)
        .limit(filter.limit)
        .lean()
        .exec(),
      this.model.countDocuments(query).exec(),
    ]);
    return {
      items: items.map((item) => fromDocument<Project>(item)),
      total,
      page: filter.page,
      limit: filter.limit,
    };
  }
  async create(project: Project): Promise<void> {
    await this.model.create(toDocument(project));
  }
  async save(project: Project, expectedVersion: number): Promise<boolean> {
    const result = await this.model
      .replaceOne(
        { _id: project.id, version: expectedVersion, deletedAt: null },
        toDocument(project),
      )
      .exec();
    return result.modifiedCount === 1;
  }
}
