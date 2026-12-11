import { Entity, Field, MongoDBRepository } from '@lib-infrastructure/database';
const activeOnly = { partialFilterExpression: { deletedAt: null } } as const;
@Entity({
  collection: 'tasks',
  versionKey: false,
  indexes: [
    { fields: { projectId: 1, number: 1 }, options: { unique: true } },
    {
      fields: { createdBy: 1, idempotencyKey: 1 },
      options: {
        unique: true,
        partialFilterExpression: { idempotencyKey: { $type: 'string' } },
      },
    },
    { fields: { projectId: 1, assigneeId: 1, status: 1 }, options: activeOnly },
  ],
})
export class TaskPersistenceEntity {
  @Field({ type: String })
  _id!: string;

  @Field({ type: String })
  projectId!: string;

  @Field({ type: String })
  typeId!: string;

  /** Version of the type's fields the custom fields were validated against. */
  @Field({ type: Number })
  schemaVersion!: number;

  @Field({ type: Object })
  customFields!: object;

  @Field({ type: Number, required: true })
  number!: number;

  @Field({ type: String })
  title!: string;

  @Field({ type: String })
  description!: string;

  @Field({ type: String })
  status!: string;

  @Field({ type: String })
  priority!: string;

  @Field({ type: String, default: null })
  assigneeId!: string;

  @Field({ type: String })
  reporterId!: string;

  @Field({ type: String })
  dueDate!: string;

  @Field({ type: Number })
  estimateMinutes!: number;

  @Field({ type: [String] })
  labels!: string[];

  @Field({ type: String })
  createdBy!: string;

  @Field({ type: String })
  reviewedBy!: string;

  @Field({ type: Date })
  reviewedAt!: Date;

  @Field({ type: String })
  reviewNote!: string;

  @Field({ type: String })
  idempotencyKey!: string;

  @Field({ type: Date, required: true })
  createdAt!: Date;

  @Field({ type: Date })
  updatedAt!: Date;

  @Field({ type: Number })
  version!: number;

  @Field({ type: Date })
  deletedAt!: Date;
}

export class TaskPersistenceRepository extends MongoDBRepository<TaskPersistenceEntity> {
  readonly entity = TaskPersistenceEntity;
}

@Entity({ collection: 'task_counters', versionKey: false })
export class TaskCounterPersistenceEntity {
  @Field({ type: String })
  _id!: string;

  @Field({ type: Number, default: 0 })
  seq!: number;
}

export class TaskCounterPersistenceRepository extends MongoDBRepository<TaskCounterPersistenceEntity> {
  readonly entity = TaskCounterPersistenceEntity;
}
