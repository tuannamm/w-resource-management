import { decisionView } from '../resource-view';
import type { Project } from '../../domain/project/project';
import type { Actor } from '../../domain/project/project-access';
import type { Task } from '../../domain/task/task';
import type {
  ProjectListItem,
  ProjectListViewRecord,
  ProjectTaskCounts,
  TaskApprovalRecord,
  TaskListItem,
  TaskListViewRecord,
} from './list-views.types';

export function emptyTaskCounts(): ProjectTaskCounts {
  return {
    todo: 0,
    in_progress: 0,
    in_review: 0,
    done: 0,
  };
}

export function projectParticipantIds(
  project: Pick<Project, 'managerId' | 'members'>,
): string[] {
  const seen = new Set<string>();
  seen.add(project.managerId);
  for (const member of project.members) {
    seen.add(member.userId);
  }
  return [...seen];
}

export function resolveUserLabel(
  displayName: unknown,
  username: unknown,
): string | null {
  for (const candidate of [displayName, username]) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

export function buildProjectListViewRecord(
  project: Project,
  managerName: string | null,
  taskCounts: ProjectTaskCounts = emptyTaskCounts(),
  lastActivityAt: string = project.updatedAt,
): ProjectListViewRecord {
  const participantIds = projectParticipantIds(project);
  return {
    id: project.id,
    name: project.name,
    key: project.key,
    status: project.status,
    reviewRound: project.reviewRound,
    submittedAt: project.submittedAt ?? null,
    submittedBy: project.submittedBy ?? null,
    decision: project.decision ?? null,
    statusBeforeArchive: project.statusBeforeArchive ?? null,
    currentApprovalRequestId: project.currentApprovalRequestId ?? null,
    managerId: project.managerId,
    managerName,
    memberCount: participantIds.length,
    participantIds,
    taskCounts: { ...taskCounts },
    budgetMinutes: project.budgetMinutes ?? null,
    consumedMinutes: project.consumedMinutes ?? 0,
    reservedMinutes: project.reservedMinutes ?? 0,
    lastActivityAt,
    createdAt: project.createdAt,
    sourceVersion: project.version,
  };
}

export function buildTaskListViewRecord(
  task: Task,
  project: Pick<Project, 'key' | 'name' | 'managerId' | 'members'>,
  assigneeName: string | null,
  approval: TaskApprovalRecord | null = null,
): TaskListViewRecord {
  return {
    id: task.id,
    projectId: task.projectId,
    projectKey: project.key,
    projectName: project.name,
    key: `${project.key}-${task.number}`,
    number: task.number,
    title: task.title,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate ?? null,
    assigneeId: task.assigneeId,
    assigneeName,
    participantIds: projectParticipantIds(project),
    approval: approval
      ? {
          pending: approval.pending,
          ...(approval.requestId !== undefined
            ? { requestId: approval.requestId }
            : {}),
          approverIds: [...approval.approverIds],
        }
      : null,
    updatedAt: task.updatedAt,
    createdAt: task.createdAt,
    sourceVersion: task.version,
  };
}

export function toProjectListItem(
  record: ProjectListViewRecord,
  actor: Pick<Actor, 'userId'>,
): ProjectListItem {
  const { participantIds, sourceVersion: _sourceVersion, ...rest } = record;
  return {
    ...rest,
    type: record.type ?? null,
    taskCounts: { ...record.taskCounts },
    reviewRound: record.reviewRound ?? 0,
    submittedAt: record.submittedAt ?? null,
    submittedBy: record.submittedBy ?? null,
    decision: decisionView(record.decision ?? null),
    statusBeforeArchive: record.statusBeforeArchive ?? null,
    currentApprovalRequestId: record.currentApprovalRequestId ?? null,
    myRole:
      actor.userId === record.managerId
        ? 'manager'
        : participantIds.includes(actor.userId)
          ? 'member'
          : null,
  };
}

export function toTaskListItem(record: TaskListViewRecord): Omit<TaskListItem, 'version' | 'canChangeStatus'> {
  const {
    participantIds: _participantIds,
    sourceVersion: _sourceVersion,
    decidedRequestIds: _decidedRequestIds,
    ...rest
  } = record;
  return {
    ...rest,
    type: record.type ?? null,
    approval: record.approval
      ? {
          pending: record.approval.pending,
          approverIds: [...record.approval.approverIds],
        }
      : null,
  };
}

export function shouldApplySourceVersion(
  currentVersion: number | undefined,
  incomingVersion: number,
): boolean {
  return currentVersion === undefined || incomingVersion > currentVersion;
}

export function shouldApplyProfileVersion(
  currentVersion: number | null | undefined,
  incomingVersion: number,
): boolean {
  if (!Number.isSafeInteger(incomingVersion) || incomingVersion < 1) {
    return false;
  }
  const current =
    typeof currentVersion === 'number' &&
    Number.isSafeInteger(currentVersion) &&
    currentVersion >= 0
      ? currentVersion
      : 0;
  return incomingVersion > current;
}
