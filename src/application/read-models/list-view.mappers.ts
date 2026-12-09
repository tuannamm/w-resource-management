import type { Project } from '../../domain/project/project';
import type { Actor } from '../../domain/project/project-access';
import type { Task } from '../../domain/task/task';
import type { TaskStatus } from '../../domain/task/task-status';
import type {
  ProjectListItem,
  ProjectListViewRecord,
  ProjectTaskCounts,
  RebuildApprovalSnapshot,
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
    taskCounts: { ...record.taskCounts },
    myRole:
      actor.userId === record.managerId
        ? 'manager'
        : participantIds.includes(actor.userId)
          ? 'member'
          : null,
  };
}

export function toTaskListItem(record: TaskListViewRecord): TaskListItem {
  const {
    participantIds: _participantIds,
    sourceVersion: _sourceVersion,
    decidedRequestIds: _decidedRequestIds,
    ...rest
  } = record;
  return {
    ...rest,
    approval: record.approval
      ? {
          pending: record.approval.pending,
          approverIds: [...record.approval.approverIds],
        }
      : null,
  };
}

export function computeTaskCounts(
  tasks: readonly Pick<Task, 'status' | 'deletedAt'>[],
): ProjectTaskCounts {
  const counts = emptyTaskCounts();
  for (const task of tasks) {
    if (task.deletedAt) continue;
    counts[task.status] += 1;
  }
  return counts;
}

function toTimestampMs(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

export function computeProjectLastActivityAt(
  projectUpdatedAt: string,
  taskUpdatedAts: readonly string[],
): string {
  let maxIso = projectUpdatedAt;
  let maxMs = toTimestampMs(projectUpdatedAt);
  for (const candidate of taskUpdatedAts) {
    const candidateMs = toTimestampMs(candidate);
    if (Number.isNaN(candidateMs)) continue;
    if (Number.isNaN(maxMs) || candidateMs > maxMs) {
      maxMs = candidateMs;
      maxIso = candidate;
    }
  }
  return maxIso;
}

function compareTimestampValues(
  aValue: string | null | undefined,
  bValue: string | null | undefined,
): number {
  const aMs = toTimestampMs(aValue);
  const bMs = toTimestampMs(bValue);
  const aValid = !Number.isNaN(aMs);
  const bValid = !Number.isNaN(bMs);
  if (!aValid && !bValid) return 0;
  if (!aValid) return -1;
  if (!bValid) return 1;
  return aMs - bMs;
}

function compareApprovalRecency(
  a: RebuildApprovalSnapshot,
  b: RebuildApprovalSnapshot,
): number {
  const updatedCmp = compareTimestampValues(a.updatedAt, b.updatedAt);
  if (updatedCmp !== 0) return updatedCmp;
  const createdCmp = compareTimestampValues(a.createdAt, b.createdAt);
  if (createdCmp !== 0) return createdCmp;
  return a.requestId.localeCompare(b.requestId);
}

export function resolveRebuildTaskApproval(
  requests: readonly RebuildApprovalSnapshot[],
  taskStatus: TaskStatus,
  projectManagerId: string,
): {
  approval: TaskApprovalRecord | null;
  decidedRequestIds: string[];
} {
  const decidedRequestIds = [
    ...new Set(
      requests
        .filter((req) => req.status !== 'pending')
        .map((req) => req.requestId),
    ),
  ].sort();

  if (requests.length === 0) {
    return { approval: null, decidedRequestIds: [] };
  }

  if (taskStatus === 'in_review') {
    const pending = requests.filter((req) => req.status === 'pending');
    if (pending.length > 0) {
      const latestPending = [...pending].sort(compareApprovalRecency).at(-1)!;
      return {
        approval: {
          pending: true,
          requestId: latestPending.requestId,
          approverIds: [projectManagerId],
        },
        decidedRequestIds,
      };
    }
  }

  const nonPending = requests.filter((req) => req.status !== 'pending');
  if (nonPending.length === 0) {
    return { approval: null, decidedRequestIds };
  }
  const latestNonPending = [...nonPending]
    .sort(compareApprovalRecency)
    .at(-1)!;
  return {
    approval: {
      pending: false,
      requestId: latestNonPending.requestId,
      approverIds: [],
    },
    decidedRequestIds,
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
