import {
  ProjectListViewPersistenceEntity,
  TaskListViewPersistenceEntity,
} from './list-view-persistence.entity';
import { persistenceModel } from '../persistence-model';
import { type Connection, type Model } from 'mongoose';
import type { TypeSummary } from '../../../../domain/type/type';
import type {
  ProjectListViewRecord,
  TaskListViewRecord,
} from '../../../../application/read-models/list-views.types';

export function getProjectListViewModel(connection: Connection): Model<any> {
  return persistenceModel(connection, ProjectListViewPersistenceEntity);
}

export function getTaskListViewModel(connection: Connection): Model<any> {
  return persistenceModel(connection, TaskListViewPersistenceEntity);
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

/** The view stores `typeId` plus a versioned snapshot of that type. */
function typeFromDocument(document: Record<string, any>): TypeSummary | null {
  if (!document.typeId || !document.type) return null;
  const { code, name, color, icon, active } = document.type;
  return { id: document.typeId, code, name, color, icon, active };
}

export function toProjectListViewDocument(
  record: ProjectListViewRecord,
  extra?: { managerNameVersion?: number },
): Record<string, unknown> {
  const { id, lastActivityAt, createdAt, ...rest } = record;
  return {
    _id: id,
    ...rest,
    submittedAt: record.submittedAt ? toDateValue(record.submittedAt) : null,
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
    reviewRound: document.reviewRound ?? 0,
    submittedAt: document.submittedAt
      ? toIsoString(document.submittedAt)
      : null,
    submittedBy: document.submittedBy ?? null,
    decision: document.decision
      ? { ...document.decision, at: toIsoString(document.decision.at) }
      : null,
    statusBeforeArchive: document.statusBeforeArchive ?? null,
    currentApprovalRequestId: document.currentApprovalRequestId ?? null,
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
    type: typeFromDocument(document),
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
    type: typeFromDocument(document),
  };
}

export {
  PROJECT_LIST_VIEW_COLLECTION,
  TASK_LIST_VIEW_COLLECTION,
} from './list-view-persistence.entity';
