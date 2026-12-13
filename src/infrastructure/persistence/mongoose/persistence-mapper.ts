import { Project, type ProjectState } from '../../../domain/project/project';
import { Task, type TaskState } from '../../../domain/task/task';
import type { CatalogType, TypeState } from '../../../domain/type/type';
import {
  TimeEntry,
  Timesheet,
  BudgetReservation,
  type TimeEntryState,
  type TimesheetState,
  type BudgetReservationState,
} from '../../../domain/time-tracking/time-tracking';
export const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function fromDocument<T>(document: any): T {
  const {
    _id,
    managerLockSeq: _managerLockSeq,
    taskLockSeq: _taskLockSeq,
    writeLockSeq: _writeLockSeq,
    budgetSeq: _budgetSeq,
    lastDueReminderAt: _lastDueReminderAt,
    dueReminderLockSeq: _dueReminderLockSeq,
    ...rest
  } = document;
  const iso = (value: unknown) =>
    value instanceof Date ? value.toISOString() : value;
  for (const field of [
    'createdAt',
    'updatedAt',
    'deletedAt',
    'managerAssignedAt',
    'reviewedAt',
    'submittedAt',
  ]) {
    if (field in rest) rest[field] = iso(rest[field]);
  }
  if (rest.members)
    rest.members = rest.members.map((member: any) => ({
      ...member,
      addedAt: iso(member.addedAt),
    }));
  if (rest.decision)
    rest.decision = { ...rest.decision, at: iso(rest.decision.at) };
  return { id: _id, ...rest } as T;
}
export function toDocument<T extends { id: string }>(value: T) {
  const { id, ...rest } = value;
  return { _id: id, ...rest };
}

export const ProjectMapper = {
  toDomain: (document: object): Project =>
    Project.reconstitute({
      ...fromDocument<ProjectState>(document),
      taskLockSeq: (document as ProjectState).taskLockSeq,
      managerLockSeq: (document as ProjectState).managerLockSeq,
      writeLockSeq: (document as ProjectState).writeLockSeq,
    }),
  toPersistence: (project: Project) => toDocument(project.toSnapshot()),
};
export const TaskMapper = {
  toDomain: (document: object): Task =>
    Task.reconstitute(fromDocument<TaskState>(document)),
  toPersistence: (task: Task) => toDocument(task.toSnapshot()),
};
export const TypeMapper = {
  toDomain: (
    document: object,
    aggregate: new (state: TypeState) => CatalogType,
  ): CatalogType => {
    const { usageSeq: _usageSeq, ...rest } = document as { usageSeq?: number };
    return new aggregate(fromDocument<TypeState>(rest));
  },
  toPersistence: (type: CatalogType) => toDocument(type.toSnapshot()),
};
export type EntryRow = Omit<TimeEntryState, 'id'> & { _id: string };
export type SheetRow = Omit<TimesheetState, 'id'> & {
  _id: string;
  editSeq?: number;
};
export type ReservationRow = Omit<BudgetReservationState, 'requestId'> & {
  _id: string;
};
export const TimeEntryMapper = {
  toDomain: (row: EntryRow): TimeEntry => {
    const { _id, ...rest } = row;
    return TimeEntry.reconstitute({ ...rest, id: _id });
  },
  toPersistence: (entry: TimeEntry): EntryRow => toDocument(entry.toSnapshot()),
};
export const TimesheetMapper = {
  toDomain: (row: SheetRow): Timesheet => {
    const { _id, editSeq: _editSeq, ...rest } = row;
    return Timesheet.reconstitute({ ...rest, id: _id });
  },
  toPersistence: (sheet: Timesheet): SheetRow => toDocument(sheet.toSnapshot()),
};
export const BudgetReservationMapper = {
  toDomain: (row: ReservationRow): BudgetReservation => {
    const { _id, ...rest } = row;
    return BudgetReservation.reconstitute({ ...rest, requestId: _id });
  },
  toPersistence: (reservation: BudgetReservation): ReservationRow => {
    const { requestId, ...rest } = reservation.toSnapshot();
    return { _id: requestId, ...rest };
  },
};
