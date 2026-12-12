import { Entity, Field, MongoDBRepository } from '@lib-infrastructure/database';
export const PROJECT_LIST_VIEW_COLLECTION = 'project_list_view';
export const TASK_LIST_VIEW_COLLECTION = 'task_list_view';
@Entity({ _id: false })
export class ProjectTaskCountsPersistenceEntity {
  @Field({ type: Number, required: true, default: 0 })
  todo!: number;

  @Field({ type: Number, required: true, default: 0 })
  in_progress!: number;

  @Field({ type: Number, required: true, default: 0 })
  in_review!: number;

  @Field({ type: Number, required: true, default: 0 })
  done!: number;
}

@Entity({
  collection: PROJECT_LIST_VIEW_COLLECTION,
  versionKey: false,
})
export class ProjectListViewPersistenceEntity {
  @Field({ type: String, required: true })
  _id!: string;

  @Field({ type: String, required: true })
  name!: string;

  @Field({ type: String, required: true })
  key!: string;

  @Field({ type: String, required: true })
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

  @Field({ type: String, default: null })
  typeId!: string;

  @Field({ type: Object, default: null })
  type!: object;

  @Field({ type: String, required: true })
  managerId!: string;

  @Field({ type: String, default: null })
  managerName!: string;

  @Field({ type: Number, required: true })
  memberCount!: number;

  @Field({ type: [String], required: true })
  participantIds!: string[];

  @Field({ type: ProjectTaskCountsPersistenceEntity, required: true })
  taskCounts!: ProjectTaskCountsPersistenceEntity;

  @Field({ type: Number, default: null })
  budgetMinutes!: number;

  @Field({ type: Number, default: 0 })
  consumedMinutes!: number;

  @Field({ type: Number, default: 0 })
  reservedMinutes!: number;

  @Field({ type: Date, required: true })
  lastActivityAt!: Date;

  @Field({ type: Date, required: true })
  createdAt!: Date;

  @Field({ type: Number, required: true })
  sourceVersion!: number;

  @Field({ type: Number, required: true, default: 0 })
  managerNameVersion!: number;
}

export class ProjectListViewPersistenceRepository extends MongoDBRepository<ProjectListViewPersistenceEntity> {
  readonly entity = ProjectListViewPersistenceEntity;
}

@Entity({ _id: false })
export class TaskApprovalPersistenceEntity {
  @Field({ type: Boolean, required: true })
  pending!: boolean;

  @Field({ type: String, required: false })
  requestId!: string;

  @Field({ type: [String], required: true })
  approverIds!: string[];
}

@Entity({
  collection: TASK_LIST_VIEW_COLLECTION,
  versionKey: false,
})
export class TaskListViewPersistenceEntity {
  @Field({ type: String, required: true })
  _id!: string;

  @Field({ type: String, required: true })
  projectId!: string;

  @Field({ type: String, default: null })
  typeId!: string;

  @Field({ type: Object, default: null })
  type!: object;

  @Field({ type: String, required: true })
  projectKey!: string;

  @Field({ type: String, required: true })
  projectName!: string;

  @Field({ type: String, required: true })
  key!: string;

  @Field({ type: Number, required: true })
  number!: number;

  @Field({ type: String, required: true })
  title!: string;

  @Field({ type: String, required: true })
  status!: string;

  @Field({ type: String, required: true })
  priority!: string;

  @Field({ type: String, default: null })
  dueDate!: string;

  @Field({ type: String, default: null })
  assigneeId!: string;

  @Field({ type: String, default: null })
  assigneeName!: string;

  @Field({ type: [String], required: true })
  participantIds!: string[];

  @Field({ type: TaskApprovalPersistenceEntity, default: null })
  approval!: TaskApprovalPersistenceEntity;

  @Field({ type: Date, required: true })
  updatedAt!: Date;

  @Field({ type: Date, required: true })
  createdAt!: Date;

  @Field({ type: Number, required: true })
  sourceVersion!: number;

  @Field({ type: Number, required: true, default: 0 })
  assigneeNameVersion!: number;

  @Field({ type: [String], required: true, default: [] })
  decidedRequestIds!: string[];
}

export class TaskListViewPersistenceRepository extends MongoDBRepository<TaskListViewPersistenceEntity> {
  readonly entity = TaskListViewPersistenceEntity;
}
