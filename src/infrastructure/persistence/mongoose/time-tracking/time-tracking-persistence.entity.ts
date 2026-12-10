import { Entity, Field, MongoDBRepository } from '@lib-infrastructure/database';
@Entity({ _id: false })
export class TimeEntryApprovalPersistenceEntity {
  @Field({ type: Date })
  approvedAt!: Date;

  @Field({ type: String })
  approvedBy!: string;

  @Field({ type: Number })
  approvedMinutes!: number;
}

@Entity({ _id: false })
export class TimeEntryOriginalPersistenceEntity {
  @Field({ type: Number })
  durationMinutes!: number;

  @Field({ type: String })
  taskId!: string;

  @Field({ type: String })
  workDate!: string;
}

@Entity({
  collection: 'time_entries',
  versionKey: false,
  indexes: [
    { fields: { userId: 1, workDate: 1, _id: 1 } },
    { fields: { projectId: 1, workDate: 1, _id: 1 } },
    { fields: { projectId: 1, userId: 1, workDate: 1, _id: 1 } },
    { fields: { projectId: 1, weekStart: 1 } },
    // Dashboard reconciliation pages a date window across all projects.
    { fields: { workDate: 1, _id: 1 } },
    {
      fields: { createdBy: 1, idempotencyKey: 1 },
      options: {
        unique: true,
        partialFilterExpression: { idempotencyKey: { $type: 'string' } },
      },
    },
  ],
})
export class TimeEntryPersistenceEntity {
  @Field({ type: String })
  _id!: string;

  @Field({ type: String, required: true })
  userId!: string;

  @Field({ type: String })
  projectId!: string;

  @Field({ type: String, required: true })
  taskId!: string;

  @Field({ type: String, required: true })
  workDate!: string;

  @Field({ type: String })
  weekStart!: string;

  @Field({ type: Number })
  durationMinutes!: number;

  @Field({ type: String })
  note!: string;

  @Field({ type: Boolean })
  billable!: boolean;

  @Field({ type: String })
  createdBy!: string;

  @Field({ type: String })
  idempotencyKey!: string;

  @Field({ type: Date })
  createdAt!: Date;

  @Field({ type: Date })
  updatedAt!: Date;

  @Field({ type: TimeEntryApprovalPersistenceEntity, default: null })
  approval!: TimeEntryApprovalPersistenceEntity;

  @Field({ type: TimeEntryOriginalPersistenceEntity, default: null })
  original!: TimeEntryOriginalPersistenceEntity;

  @Field({ type: Boolean, default: false })
  addedBySm!: boolean;

  @Field({ type: Boolean, default: false })
  editedBySm!: boolean;

  @Field({ type: Boolean, default: false })
  pendingChange!: boolean;

  @Field({ type: Date })
  deletedAt!: Date;

  @Field({ type: String })
  deletedBy!: string;

  @Field({ type: Number })
  version!: number;
}

export class TimeEntryPersistenceRepository extends MongoDBRepository<TimeEntryPersistenceEntity> {
  readonly entity = TimeEntryPersistenceEntity;
}

@Entity({
  collection: 'timesheets',
  versionKey: false,
  indexes: [
    { fields: { projectId: 1, weekStart: 1 }, options: { unique: true } },
    { fields: { projectId: 1, weekStart: 1, _id: 1 } },
    { fields: { projectId: 1, status: 1, weekStart: 1, _id: 1 } },
  ],
})
export class TimesheetPersistenceEntity {
  @Field({ type: String })
  _id!: string;

  @Field({ type: String, required: true })
  projectId!: string;

  @Field({ type: String, required: true })
  weekStart!: string;

  @Field({ type: String })
  status!: string;

  @Field({ type: Number, default: 0 })
  round!: number;

  @Field({ type: Boolean, default: false })
  includeApproved!: boolean;

  @Field({ type: [String], default: undefined })
  roundEntryIds!: string[];

  @Field({ type: String })
  submittedBy!: string;

  @Field({ type: Date })
  submittedAt!: Date;

  @Field({ type: String })
  reviewedBy!: string;

  @Field({ type: Date })
  reviewedAt!: Date;

  @Field({ type: String })
  reviewNote!: string;

  @Field({ type: String })
  currentApprovalRequestId!: string;

  @Field({ type: [String], default: undefined })
  decidedRequestIds!: string[];

  @Field({ type: String })
  reservationRequestId!: string;

  @Field({ type: Number })
  editSeq!: number;

  @Field({ type: Date })
  createdAt!: Date;

  @Field({ type: Date })
  updatedAt!: Date;

  @Field({ type: Number })
  version!: number;
}

export class TimesheetPersistenceRepository extends MongoDBRepository<TimesheetPersistenceEntity> {
  readonly entity = TimesheetPersistenceEntity;
}
