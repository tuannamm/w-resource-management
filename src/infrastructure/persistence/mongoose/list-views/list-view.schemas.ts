import { Schema, type Connection, type Model } from 'mongoose';
import type {
  ProjectListViewRecord,
  TaskListViewRecord,
} from '../../../../application/read-models/list-views.types';
import { PROJECT_NAME_COLLATION } from '../../../../bootstrap/list-specs';

export const PROJECT_LIST_VIEW_COLLECTION = 'project_list_view';
export const TASK_LIST_VIEW_COLLECTION = 'task_list_view';

const PROJECT_LIST_VIEW_MODEL_NAME = 'ResourceProjectListView';
const TASK_LIST_VIEW_MODEL_NAME = 'ResourceTaskListView';

const projectTaskCountsSchema = new Schema(
  {
    todo: { type: Number, required: true, default: 0 },
    in_progress: { type: Number, required: true, default: 0 },
    in_review: { type: Number, required: true, default: 0 },
    done: { type: Number, required: true, default: 0 },
  },
  { _id: false },
);

export const projectListViewSchema = new Schema(
  {
    _id: { type: String, required: true },
    name: { type: String, required: true },
    key: { type: String, required: true },
    status: { type: String, required: true },
    managerId: { type: String, required: true },
    managerName: { type: String, default: null },
    memberCount: { type: Number, required: true },
    participantIds: { type: [String], required: true },
    taskCounts: { type: projectTaskCountsSchema, required: true },
    budgetMinutes: { type: Number, default: null },
    consumedMinutes: { type: Number, default: 0 },
    reservedMinutes: { type: Number, default: 0 },
    lastActivityAt: { type: Date, required: true },
    createdAt: { type: Date, required: true },
    sourceVersion: { type: Number, required: true },
    managerNameVersion: { type: Number, required: true, default: 0 },
  },
  { collection: PROJECT_LIST_VIEW_COLLECTION, versionKey: false },
);

const viCollation = { collation: PROJECT_NAME_COLLATION } as const;

projectListViewSchema.index({ createdAt: 1, _id: 1 });
projectListViewSchema.index({ name: 1, _id: 1 }, viCollation);
projectListViewSchema.index({ key: 1, _id: 1 });

projectListViewSchema.index({ status: 1, createdAt: 1, _id: 1 });
projectListViewSchema.index({ status: 1, name: 1, _id: 1 }, viCollation);
projectListViewSchema.index({ status: 1, key: 1, _id: 1 });

projectListViewSchema.index({ participantIds: 1, createdAt: 1, _id: 1 });
projectListViewSchema.index(
  { participantIds: 1, name: 1, _id: 1 },
  viCollation,
);
projectListViewSchema.index({ participantIds: 1, key: 1, _id: 1 });

projectListViewSchema.index({
  participantIds: 1,
  status: 1,
  createdAt: 1,
  _id: 1,
});
projectListViewSchema.index(
  { participantIds: 1, status: 1, name: 1, _id: 1 },
  viCollation,
);
projectListViewSchema.index({ participantIds: 1, status: 1, key: 1, _id: 1 });
projectListViewSchema.index({ managerId: 1 });

const taskApprovalSchema = new Schema(
  {
    pending: { type: Boolean, required: true },
    requestId: { type: String, required: false },
    approverIds: { type: [String], required: true },
  },
  { _id: false },
);

export const taskListViewSchema = new Schema(
  {
    _id: { type: String, required: true },
    projectId: { type: String, required: true },
    projectKey: { type: String, required: true },
    projectName: { type: String, required: true },
    key: { type: String, required: true },
    number: { type: Number, required: true },
    title: { type: String, required: true },
    status: { type: String, required: true },
    priority: { type: String, required: true },
    dueDate: { type: String, default: null },
    assigneeId: { type: String, default: null },
    assigneeName: { type: String, default: null },
    participantIds: { type: [String], required: true },
    approval: { type: taskApprovalSchema, default: null },
    updatedAt: { type: Date, required: true },
    createdAt: { type: Date, required: true },
    sourceVersion: { type: Number, required: true },
    assigneeNameVersion: { type: Number, required: true, default: 0 },
    decidedRequestIds: { type: [String], required: true, default: [] },
  },
  { collection: TASK_LIST_VIEW_COLLECTION, versionKey: false },
);

taskListViewSchema.index({ projectId: 1, number: 1, _id: 1 });
taskListViewSchema.index({ projectId: 1, createdAt: 1, _id: 1 });
taskListViewSchema.index({ projectId: 1, status: 1, number: 1, _id: 1 });
taskListViewSchema.index({ projectId: 1, status: 1, createdAt: 1, _id: 1 });
taskListViewSchema.index({ projectId: 1, assigneeId: 1, number: 1, _id: 1 });
taskListViewSchema.index({ projectId: 1, assigneeId: 1, createdAt: 1, _id: 1 });
taskListViewSchema.index({ projectId: 1, priority: 1, number: 1, _id: 1 });
taskListViewSchema.index({ projectId: 1, priority: 1, createdAt: 1, _id: 1 });

taskListViewSchema.index({
  projectId: 1,
  participantIds: 1,
  number: 1,
  _id: 1,
});
taskListViewSchema.index({
  projectId: 1,
  participantIds: 1,
  createdAt: 1,
  _id: 1,
});
taskListViewSchema.index({
  projectId: 1,
  participantIds: 1,
  status: 1,
  number: 1,
  _id: 1,
});
taskListViewSchema.index({
  projectId: 1,
  participantIds: 1,
  status: 1,
  createdAt: 1,
  _id: 1,
});
taskListViewSchema.index({
  projectId: 1,
  participantIds: 1,
  assigneeId: 1,
  number: 1,
  _id: 1,
});
taskListViewSchema.index({
  projectId: 1,
  participantIds: 1,
  assigneeId: 1,
  createdAt: 1,
  _id: 1,
});
taskListViewSchema.index({
  projectId: 1,
  participantIds: 1,
  priority: 1,
  number: 1,
  _id: 1,
});
taskListViewSchema.index({
  projectId: 1,
  participantIds: 1,
  priority: 1,
  createdAt: 1,
  _id: 1,
});

taskListViewSchema.index({ assigneeId: 1 });

taskListViewSchema.index({
  assigneeId: 1,
  participantIds: 1,
  number: 1,
  _id: 1,
});
taskListViewSchema.index({
  assigneeId: 1,
  participantIds: 1,
  createdAt: 1,
  _id: 1,
});
taskListViewSchema.index({
  assigneeId: 1,
  participantIds: 1,
  status: 1,
  number: 1,
  _id: 1,
});
taskListViewSchema.index({
  assigneeId: 1,
  participantIds: 1,
  status: 1,
  createdAt: 1,
  _id: 1,
});

export function getProjectListViewModel(connection: Connection): Model<any> {
  return (
    connection.models[PROJECT_LIST_VIEW_MODEL_NAME] ??
    connection.model(PROJECT_LIST_VIEW_MODEL_NAME, projectListViewSchema)
  );
}

export function getTaskListViewModel(connection: Connection): Model<any> {
  return (
    connection.models[TASK_LIST_VIEW_MODEL_NAME] ??
    connection.model(TASK_LIST_VIEW_MODEL_NAME, taskListViewSchema)
  );
}

function toIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function toDateValue(value: string | Date, fallback?: Date): Date {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? (fallback ?? new Date(0)) : value;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? (fallback ?? new Date(0)) : parsed;
}

export function toProjectListViewDocument(
  record: ProjectListViewRecord,
  extra?: { managerNameVersion?: number },
): Record<string, unknown> {
  const { id, lastActivityAt, createdAt, ...rest } = record;
  return {
    _id: id,
    ...rest,
    lastActivityAt: toDateValue(lastActivityAt),
    createdAt: toDateValue(createdAt),
    managerNameVersion: extra?.managerNameVersion ?? 0,
  };
}

export function fromProjectListViewDocument(
  document: Record<string, any>,
): ProjectListViewRecord {
  return {
    id: String(document._id),
    name: document.name,
    key: document.key,
    status: document.status,
    managerId: document.managerId,
    managerName: document.managerName ?? null,
    memberCount: document.memberCount,
    participantIds: [...(document.participantIds ?? [])],
    taskCounts: {
      todo: document.taskCounts?.todo ?? 0,
      in_progress: document.taskCounts?.in_progress ?? 0,
      in_review: document.taskCounts?.in_review ?? 0,
      done: document.taskCounts?.done ?? 0,
    },
    budgetMinutes: document.budgetMinutes ?? null,
    consumedMinutes: document.consumedMinutes ?? 0,
    reservedMinutes: document.reservedMinutes ?? 0,
    lastActivityAt: toIsoString(document.lastActivityAt),
    createdAt: toIsoString(document.createdAt),
    sourceVersion: document.sourceVersion,
  };
}

export function toTaskListViewDocument(
  record: TaskListViewRecord,
  extra?: { assigneeNameVersion?: number; decidedRequestIds?: string[] },
): Record<string, unknown> {
  const { id, updatedAt, createdAt, decidedRequestIds, ...rest } = record;
  return {
    _id: id,
    ...rest,
    updatedAt: toDateValue(updatedAt),
    createdAt: toDateValue(createdAt),
    assigneeNameVersion: extra?.assigneeNameVersion ?? 0,
    decidedRequestIds: extra?.decidedRequestIds ?? decidedRequestIds ?? [],
  };
}

export function fromTaskListViewDocument(
  document: Record<string, any>,
): TaskListViewRecord {
  return {
    id: String(document._id),
    projectId: document.projectId,
    projectKey: document.projectKey,
    projectName: document.projectName,
    key: document.key,
    number: document.number,
    title: document.title,
    status: document.status,
    priority: document.priority,
    dueDate: document.dueDate ?? null,
    assigneeId: document.assigneeId ?? null,
    assigneeName: document.assigneeName ?? null,
    participantIds: [...(document.participantIds ?? [])],
    approval: document.approval
      ? {
          pending: Boolean(document.approval.pending),
          ...(document.approval.requestId !== undefined
            ? { requestId: String(document.approval.requestId) }
            : {}),
          approverIds: [...(document.approval.approverIds ?? [])],
        }
      : null,
    decidedRequestIds: [...(document.decidedRequestIds ?? [])],
    updatedAt: toIsoString(document.updatedAt),
    createdAt: toIsoString(document.createdAt),
    sourceVersion: document.sourceVersion,
  };
}
