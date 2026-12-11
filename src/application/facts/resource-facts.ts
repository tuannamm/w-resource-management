import type { Project, ProjectStatus } from '../../domain/project/project';
import type { Task } from '../../domain/task/task';
import type { TaskStatus } from '../../domain/task/task-status';
import type { CatalogType, TypeKind } from '../../domain/type/type';
import type {
  TimeEntry,
  TimesheetStatus,
} from '../../domain/time-tracking/time-tracking';

/** Full project row, so a consumer can apply any project fact by version alone. */
export interface ProjectRow {
  projectId: string;
  typeId: string | null;
  projectName: string;
  key: string;
  status: ProjectStatus;
  managerId: string;
  memberIds: string[];
  budgetMinutes: number | null;
  submittedAt: string | null;
  entityVersion: number;
}
export function projectRow(project: Project): ProjectRow {
  return {
    projectId: project.id,
    typeId: project.typeId ?? null,
    projectName: project.name,
    key: project.key,
    status: project.status,
    managerId: project.managerId,
    memberIds: project.members.map((member) => member.userId),
    budgetMinutes: project.budgetMinutes ?? null,
    submittedAt: project.submittedAt ?? null,
    entityVersion: project.version,
  };
}

export interface TaskRow {
  taskId: string;
  projectId: string;
  typeId: string | null;
  status: TaskStatus;
  assigneeId: string | null;
  entityVersion: number;
}
export function taskRow(task: Task): TaskRow {
  return {
    taskId: task.id,
    projectId: task.projectId,
    typeId: task.typeId ?? null,
    status: task.status,
    assigneeId: task.assigneeId,
    entityVersion: task.version,
  };
}

/** Additive on top of the row: what a new task was created with. */
export interface TaskCreatedRow extends TaskRow {
  schemaVersion: number | null;
  customFields: Record<string, unknown>;
}
export function taskCreatedRow(task: Task): TaskCreatedRow {
  return {
    ...taskRow(task),
    schemaVersion: task.schemaVersion ?? null,
    customFields: task.customFields ?? {},
  };
}
export interface TaskCustomFieldsChangedFact {
  taskId: string;
  projectId: string;
  schemaVersion: number;
  changedKeys: string[];
  entityVersion: number;
}

export interface EntryValues {
  taskId: string;
  userId: string;
  workDate: string;
  weekStart: string;
  minutes: number;
}
export interface TimeEntryFact extends EntryValues {
  entryId: string;
  projectId: string;
  approvedMinutes: number | null;
  previous: EntryValues | null;
  entityVersion: number;
}
function entryValues(entry: TimeEntry): EntryValues {
  return {
    taskId: entry.taskId,
    userId: entry.userId,
    workDate: entry.workDate,
    weekStart: entry.weekStart,
    minutes: entry.deletedAt ? 0 : entry.durationMinutes,
  };
}
export function timeEntryFact(
  entry: TimeEntry,
  previous: TimeEntry | null,
): TimeEntryFact {
  return {
    entryId: entry.id,
    projectId: entry.projectId,
    ...entryValues(entry),
    approvedMinutes: entry.approval?.approvedMinutes ?? null,
    previous: previous ? entryValues(previous) : null,
    entityVersion: entry.version ?? 1,
  };
}

export interface BudgetFact {
  projectId: string;
  budgetMinutes: number | null;
  consumedMinutes: number;
  reservedMinutes: number;
  budgetSeq: number;
}
export interface TimesheetDecisionFact {
  timesheetId: string;
  projectId: string;
  weekStart: string;
  status: TimesheetStatus;
  entityVersion: number;
}

/** Full catalog row; `entityVersion` is the type's own version. */
export interface TypeFact {
  typeId: string;
  code: string;
  name: string;
  color: string;
  icon: string;
  active: boolean;
  entityVersion: number;
  /** Task types only; moves when the field set changes. */
  schemaVersion?: number;
}
export function typeFact(type: CatalogType): TypeFact {
  const schema = type.currentSchema();
  return {
    typeId: type.id,
    code: type.code,
    name: type.name,
    color: type.color,
    icon: type.icon,
    active: type.active,
    entityVersion: type.version,
    ...(schema ? { schemaVersion: schema.version } : {}),
  };
}

export type TypeFactKey = `${TypeKind}_type.${
  | 'created'
  | 'updated'
  | 'activated'
  | 'deactivated'}`;

export interface ResourceFactData extends Record<TypeFactKey, TypeFact> {
  'project.created': ProjectRow;
  'project.updated': ProjectRow;
  'project.archived': ProjectRow;
  'project.restored': ProjectRow;
  'project.deleted': ProjectRow;
  'project.member_removed': ProjectRow & { userId: string };
  'project.budget_changed': BudgetFact;
  'task.created': TaskCreatedRow;
  'task.status_changed': TaskRow & { from: TaskStatus; to: TaskStatus };
  'task.assignee_changed': TaskRow & { previousAssigneeId: string | null };
  'task.deleted': TaskRow;
  'task.custom_fields_changed': TaskCustomFieldsChangedFact;
  /** No longer emitted (task types are fixed at creation); old events still exist. */
  'task.type_changed': TaskRow & { previousTypeId: string | null };
  'time_entry.created': TimeEntryFact;
  'time_entry.updated': TimeEntryFact;
  'time_entry.deleted': TimeEntryFact;
  'timesheet.approved': TimesheetDecisionFact;
  'timesheet.rejected': TimesheetDecisionFact;
}
export type ResourceFactKey = keyof ResourceFactData;

export type ResourceFact = {
  [K in ResourceFactKey]: { key: K; data: ResourceFactData[K] };
}[ResourceFactKey];

/** Records facts in the caller's transaction. */
export interface ResourceFacts {
  publish<K extends ResourceFactKey>(
    key: K,
    data: ResourceFactData[K],
  ): Promise<void>;
  /** Same facts as repeated `publish`, persisted in bulk. */
  publishAll(facts: readonly ResourceFact[]): Promise<void>;
}
