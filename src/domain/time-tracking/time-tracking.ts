import type { Actor } from '../actor';
import type { ProjectAccess } from '../project/project-access';
export type { Actor } from '../actor';
export { canSeeProject, isParticipant } from '../project/project-access';
import { DomainError } from '../errors/domain-error';

export type TimesheetStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export interface ProjectFacts extends ProjectAccess {
  id: string;
  status: 'active' | 'archived';
}
export interface TimeEntry {
  id: string;
  userId: string;
  projectId: string;
  taskId: string | null;
  workDate: string;
  weekStart: string;
  durationMinutes: number;
  note?: string;
  billable: boolean;
  createdBy: string;
  idempotencyKey?: string;
  createdAt: Date;
  updatedAt: Date;
}
export interface Timesheet {
  id: string;
  userId: string;
  weekStart: string;
  status: TimesheetStatus;
  submittedAt?: Date;
  reviewedBy?: string;
  reviewedAt?: Date;
  reviewNote?: string;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}
const ERROR_MESSAGES = {
  PROJECT_NOT_FOUND: 'Project not found',
  TIME_ENTRY_NOT_FOUND: 'Time entry not found',
  TIMESHEET_NOT_FOUND: 'Timesheet not found',
  PROJECT_ARCHIVED: 'Archived projects cannot accept time entry changes',
  INVALID_TRANSITION: 'This timesheet status transition is not allowed',
  DAILY_LIMIT_EXCEEDED: 'Total time for this day cannot exceed 1440 minutes',
  TIMESHEET_LOCKED: 'Timesheet of this week is submitted or approved',
  CONCURRENT_UPDATE:
    'Timesheet was changed by another request; reload and try again',
  VALIDATION_ERROR: 'Date range must be ordered and include at most 31 days',
  TASK_PROJECT_MISMATCH:
    'Task does not belong to this project or has been deleted',
  INVALID_WEEK: 'Week start must be a Monday',
  FUTURE_WORK_DATE: 'Work date cannot be after today',
  FORBIDDEN: 'You are not allowed to perform this action',
  SELF_APPROVAL_FORBIDDEN:
    'You cannot approve, reject or reopen your own timesheet',
} as const;
export function fail(code: keyof typeof ERROR_MESSAGES): never {
  throw new DomainError(
    code,
    ERROR_MESSAGES[code],
    code === 'VALIDATION_ERROR' ? { fields: ['from', 'to'] } : undefined,
  );
}
export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
// Calendar dates are handled in UTC so DST cannot shift the Monday boundary.
export function weekOf(date: string): string {
  const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}
export function requireMonday(date: string): void {
  if (weekOf(date) !== date) fail('INVALID_WEEK');
}
export function requireRange(from: string, to: string): void {
  if (to < from || to > addDays(from, 30)) fail('VALIDATION_ERROR');
}
export function canReadProjectEntries(
  project: ProjectFacts,
  actor: Actor,
): boolean {
  return (
    project.managerId === actor.userId ||
    actor.permissions.has('projects:read-all') ||
    actor.permissions.has('projects:manage-all') ||
    actor.permissions.has('timesheets:read-all')
  );
}
export function requireUnlocked(status?: TimesheetStatus): void {
  if (status === 'submitted' || status === 'approved') fail('TIMESHEET_LOCKED');
}
export function transition(from: TimesheetStatus, to: TimesheetStatus): void {
  const allowed: Record<TimesheetStatus, TimesheetStatus[]> = {
    draft: ['submitted'],
    submitted: ['approved', 'rejected'],
    rejected: ['submitted'],
    approved: ['draft'],
  };
  if (!allowed[from].includes(to)) fail('INVALID_TRANSITION');
}
export function summarize(weekStart: string, entries: TimeEntry[]) {
  const dailyMinutes: Record<string, number> = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [addDays(weekStart, i), 0]),
  );
  for (const entry of entries)
    dailyMinutes[entry.workDate] += entry.durationMinutes;
  return {
    dailyMinutes,
    totalMinutes: Object.values(dailyMinutes).reduce(
      (sum, value) => sum + value,
      0,
    ),
  };
}
