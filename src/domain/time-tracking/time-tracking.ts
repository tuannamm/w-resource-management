import type { Actor } from '../actor';
import type { ProjectAccess } from '../project/project-access';
export type { Actor } from '../actor';
export { canSeeProject, isParticipant } from '../project/project-access';
import { DomainError } from '../errors/domain-error';

export type TimesheetStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export const ENTRY_STEP_MINUTES = 15;
export const MAX_ENTRY_MINUTES = 1440;
export interface ProjectFacts extends ProjectAccess {
  id: string;
  name: string;
  status: 'active' | 'archived';
  /** Absent = no budget (unlimited). Immutable once the project exists. */
  budgetMinutes?: number;
}
/** Last member values, frozen at first SM edit or approval. */
export interface EntryOriginal {
  taskId: string;
  workDate: string;
  durationMinutes: number;
}
export interface EntryApproval {
  approvedAt: Date;
  approvedBy: string;
  approvedMinutes: number;
}
export interface TimeEntry {
  id: string;
  userId: string;
  projectId: string;
  taskId: string;
  workDate: string;
  weekStart: string;
  durationMinutes: number;
  note?: string;
  billable: boolean;
  createdBy: string;
  idempotencyKey?: string;
  createdAt: Date;
  updatedAt: Date;
  approval?: EntryApproval | null;
  original?: EntryOriginal | null;
  addedBySm?: boolean;
  editedBySm?: boolean;
  pendingChange?: boolean;
  /** Set when an SM removed the entry during review; retained for pending refunds. */
  deletedAt?: Date;
  deletedBy?: string;
  version?: number;
}
export interface Timesheet {
  id: string;
  projectId: string;
  weekStart: string;
  status: TimesheetStatus;
  round?: number;
  includeApproved?: boolean;
  roundEntryIds?: string[];
  /** The project manager who submitted it. */
  submittedBy?: string;
  submittedAt?: Date;
  reviewedBy?: string;
  reviewedAt?: Date;
  reviewNote?: string;
  /** Request id of the current approval round, recorded on approval_request.created. */
  currentApprovalRequestId?: string;
  /** Durable set of approval request ids already decided for this sheet. */
  decidedRequestIds?: string[];
  /** Request id of the budget reservation currently attached (blocks SM edits). */
  reservationRequestId?: string;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}
export type ReservationStatus = 'guarded' | 'held' | 'committed' | 'released';
export interface BudgetReservation {
  requestId: string;
  projectId: string;
  timesheetId: string;
  minutes: number;
  status: ReservationStatus;
  createdAt: Date;
  expiresAt: Date;
}
export interface BudgetSnapshot {
  projectId: string;
  budgetMinutes: number | null;
  consumedMinutes: number;
  reservedMinutes: number;
}
export interface BudgetImpact extends BudgetSnapshot {
  timesheetId: string;
  requestedMinutes: number;
  deltaMinutes: number;
  unapprovedMinutes: number;
  approvedMinutes: number;
  currentApprovedMinutes: number;
  approvedDeltaMinutes: number;
  /** Minutes still free once approved hours and held reservations are counted; null without budget. */
  remainingMinutes: number | null;
  shortfallMinutes: number;
  exceedsBudget: boolean;
}
/** Reviewer-added rows are owned by the SM and only SMs may touch them. */
export function isReviewerAdded(entry: Pick<TimeEntry, 'addedBySm'>): boolean {
  return entry.addedBySm === true;
}
/** Any entry added or adjusted by a senior manager can only be changed or deleted by an SM. */
export function isReviewedBySm(
  entry: Pick<TimeEntry, 'approval' | 'addedBySm' | 'editedBySm'>,
): boolean {
  return Boolean(entry.approval || entry.addedBySm || entry.editedBySm);
}
export function belongsToRound(entry: TimeEntry, sheet: Timesheet): boolean {
  return sheet.roundEntryIds
    ? sheet.roundEntryIds.includes(entry.id)
    : !entry.approval || Boolean(sheet.includeApproved || entry.pendingChange);
}
export function eligibleForRound(
  entry: TimeEntry,
  includeApproved: boolean,
): boolean {
  return (
    (!entry.deletedAt || Boolean(entry.approval && entry.pendingChange)) &&
    (!entry.approval || includeApproved || Boolean(entry.pendingChange))
  );
}
export function sumMinutes(
  entries: readonly Pick<TimeEntry, 'durationMinutes'>[],
): number {
  return entries.reduce((sum, entry) => sum + entry.durationMinutes, 0);
}
const ERROR_MESSAGES = {
  PROJECT_NOT_FOUND: 'Project not found',
  TIME_ENTRY_NOT_FOUND: 'Time entry not found',
  TIMESHEET_NOT_FOUND: 'Timesheet not found',
  PROJECT_ARCHIVED: 'Archived projects cannot accept time entry changes',
  INVALID_TRANSITION: 'This timesheet status transition is not allowed',
  DAILY_LIMIT_EXCEEDED: 'Total time for this day cannot exceed 1440 minutes',
  TIMESHEET_LOCKED: 'Timesheet of this week is submitted',
  CONCURRENT_UPDATE:
    'Timesheet was changed by another request; reload and try again',
  VALIDATION_ERROR: 'Date range must be ordered and include at most 31 days',
  TASK_PROJECT_MISMATCH:
    'Task does not belong to this project or has been deleted',
  INVALID_WEEK: 'Week start must be a Monday',
  FUTURE_WORK_DATE: 'Work date cannot be after today',
  FORBIDDEN: 'You are not allowed to perform this action',
  INVALID_DURATION: 'Duration must be a positive multiple of 15 minutes',
  TASK_REQUIRED: 'A task is required for every time entry',
  WORK_DATE_OUTSIDE_WEEK: 'Work date must stay inside the timesheet week',
  TIMESHEET_NOT_SUBMITTED: 'Timesheet is not waiting for review',
  TIMESHEET_EMPTY: 'Timesheet has no time entries to submit',
  BUDGET_RESERVED: 'Timesheet budget is already reserved for approval',
  ENTRY_OUTSIDE_ROUND: 'Approved entry is not included in this review round',
  NOT_PROJECT_MANAGER: 'Only the project manager can submit a timesheet',
  REVIEWER_IS_PARTICIPANT:
    'A project participant cannot review its own timesheet',
  REVIEWER_ENTRY: 'This entry was added by the reviewer',
  ENTRY_REVIEWED_BY_SM:
    'This entry was approved, added or edited by a senior manager and can only be edited during review',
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
/** BT-D2: durations are stored in minutes and must be whole quarter hours. */
export function requireQuarterHours(minutes: number): void {
  if (
    !Number.isInteger(minutes) ||
    minutes < ENTRY_STEP_MINUTES ||
    minutes > MAX_ENTRY_MINUTES ||
    minutes % ENTRY_STEP_MINUTES !== 0
  )
    fail('INVALID_DURATION');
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
/** Who may open a project timesheet: participants, global readers and reviewers. */
export function canReadProjectTimesheet(
  project: ProjectFacts,
  actor: Actor,
): boolean {
  return (
    canReadProjectEntries(project, actor) ||
    actor.permissions.has('approvals:decide') ||
    project.members.some((member) => member.userId === actor.userId)
  );
}
export function canReviewTimesheet(actor: Actor): boolean {
  return actor.permissions.has('approvals:decide');
}
export function requireUnlocked(status?: TimesheetStatus): void {
  if (status === 'submitted') fail('TIMESHEET_LOCKED');
}
export function transition(from: TimesheetStatus, to: TimesheetStatus): void {
  const allowed: Record<TimesheetStatus, TimesheetStatus[]> = {
    draft: ['submitted'],
    submitted: ['approved', 'rejected'],
    rejected: ['submitted'],
    approved: ['submitted'],
  };
  if (!allowed[from].includes(to)) fail('INVALID_TRANSITION');
}
export function summarize(
  weekStart: string,
  entries: readonly Pick<TimeEntry, 'workDate' | 'durationMinutes'>[],
) {
  const dailyMinutes: Record<string, number> = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [addDays(weekStart, i), 0]),
  );
  for (const entry of entries)
    if (entry.workDate in dailyMinutes)
      dailyMinutes[entry.workDate] += entry.durationMinutes;
  return {
    dailyMinutes,
    totalMinutes: Object.values(dailyMinutes).reduce(
      (sum, value) => sum + value,
      0,
    ),
  };
}
export function snapshotOf(
  entry: Pick<TimeEntry, 'taskId' | 'workDate' | 'durationMinutes'>,
): EntryOriginal {
  return {
    taskId: entry.taskId,
    workDate: entry.workDate,
    durationMinutes: entry.durationMinutes,
  };
}
export function budgetImpact(
  snapshot: BudgetSnapshot,
  timesheetId: string,
  requestedMinutes: number,
  breakdown: Pick<
    BudgetImpact,
    | 'unapprovedMinutes'
    | 'approvedMinutes'
    | 'currentApprovedMinutes'
    | 'approvedDeltaMinutes'
  > = {
    unapprovedMinutes: requestedMinutes,
    approvedMinutes: 0,
    currentApprovedMinutes: 0,
    approvedDeltaMinutes: 0,
  },
): BudgetImpact {
  const { budgetMinutes } = snapshot;
  const used = snapshot.consumedMinutes + snapshot.reservedMinutes;
  const shortfallMinutes =
    budgetMinutes === null
      ? 0
      : Math.max(0, used + requestedMinutes - budgetMinutes);
  return {
    ...snapshot,
    timesheetId,
    requestedMinutes,
    deltaMinutes: requestedMinutes,
    ...breakdown,
    remainingMinutes:
      budgetMinutes === null ? null : Math.max(0, budgetMinutes - used),
    shortfallMinutes,
    exceedsBudget: shortfallMinutes > 0,
  };
}
