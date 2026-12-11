import { Entity, Field, MongoDBRepository } from '@lib-infrastructure/database';
@Entity({ _id: false })
export class ProjectMemberPersistenceEntity {
  @Field({ type: String, required: true })
  userId!: string;

  @Field({ type: String, required: true })
  addedBy!: string;

  @Field({ type: Date, required: true })
  addedAt!: Date;

  @Field({ type: String })
  idempotencyKey!: string;
}

@Entity({
  collection: 'projects',
  versionKey: false,
  indexes: [
    { fields: { key: 1 }, options: { unique: true } },
    {
      fields: { createdBy: 1, idempotencyKey: 1 },
      options: {
        unique: true,
        partialFilterExpression: { idempotencyKey: { $type: 'string' } },
      },
    },
  ],
})
export class ProjectPersistenceEntity {
  @Field({ type: String })
  _id!: string;

  @Field({ type: String, required: true })
  key!: string;

  @Field({ type: String, required: true })
  name!: string;

  @Field({ type: String })
  description!: string;

  @Field({ type: String })
  status!: string;

  @Field({ type: Number, default: 0 })
  reviewRound!: number;
  @Field({ type: Date })
  submittedAt!: Date;
  @Field({ type: String })
  submittedBy!: string;
  @Field({ type: Object })
  decision!: object;
  @Field({ type: String })
  statusBeforeArchive!: string;
  @Field({ type: String })
  currentApprovalRequestId!: string;
  @Field({ type: [String] })
  decidedRequestIds!: string[];
  @Field({ type: String })
  reservationRequestId!: string;
  @Field({ type: Number })
  taskLockSeq!: number;
  @Field({ type: Number })
  managerLockSeq!: number;
  @Field({ type: Number })
  writeLockSeq!: number;

  @Field({ type: String })
  typeId!: string;

  @Field({ type: String })
  managerId!: string;

  @Field({ type: Number, min: 0 })
  approvalRevision!: number;

  @Field({ type: String })
  managerAssignedBy!: string;

  @Field({ type: Date })
  managerAssignedAt!: Date;

  @Field({ type: [ProjectMemberPersistenceEntity] })
  members!: ProjectMemberPersistenceEntity[];

  @Field({ type: String })
  startDate!: string;

  @Field({ type: String })
  endDate!: string;

  @Field({ type: Number, min: 1 })
  budgetMinutes!: number;

  @Field({ type: Number, min: 0 })
  consumedMinutes!: number;

  @Field({ type: Number, min: 0 })
  reservedMinutes!: number;

  /** Orders project.budget_changed; moved only by the budget repository. */
  @Field({ type: Number })
  budgetSeq!: number;

  @Field({ type: String })
  createdBy!: string;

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

export class ProjectPersistenceRepository extends MongoDBRepository<ProjectPersistenceEntity> {
  readonly entity = ProjectPersistenceEntity;
}
