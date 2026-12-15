import { copyState } from '../snapshot';
import type { Actor } from '../actor';
import type { ProjectAccess } from '../project/project-access';
import { requireActive } from '../project/project';

export type { Actor } from '../actor';
export { canSeeProject, isParticipant } from '../project/project-access';
import { DomainError } from '../errors/domain-error';

export type TimesheetStatus = 'draft' | 'submitted' | 'approved' | 'rejected';
export const ENTRY_STEP_MINUTES = 15;
export const MAX_ENTRY_MINUTES = 1440;
export interface ProjectFacts extends ProjectAccess {
  id: string;
  name: string;
  status: 'active' | 'submitted' | 'completed' | 'archived';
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
export interface TimeEntryState {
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

export class TimeEntry {
  readonly #state: TimeEntryState;

  get id(): TimeEntryState['id'] {
    return this.#state.id;
  }
  get userId(): TimeEntryState['userId'] {
    return this.#state.userId;
  }
  get projectId(): TimeEntryState['projectId'] {
    return this.#state.projectId;
  }
  get taskId(): TimeEntryState['taskId'] {
    return this.#state.taskId;
  }
  get workDate(): TimeEntryState['workDate'] {
    return this.#state.workDate;
  }
  get weekStart(): TimeEntryState['weekStart'] {
    return this.#state.weekStart;
  }
  get durationMinutes(): TimeEntryState['durationMinutes'] {
    return this.#state.durationMinutes;
  }
  get note(): TimeEntryState['note'] {
    return this.#state.note;
  }
  get billable(): TimeEntryState['billable'] {
    return this.#state.billable;
  }
  get createdBy(): TimeEntryState['createdBy'] {
    return this.#state.createdBy;
  }
  get idempotencyKey(): TimeEntryState['idempotencyKey'] {
    return this.#state.idempotencyKey;
  }
  get createdAt(): TimeEntryState['createdAt'] {
    return copyState(this.#state.createdAt);
  }
  get updatedAt(): TimeEntryState['updatedAt'] {
    return copyState(this.#state.updatedAt);
  }
  get approval(): TimeEntryState['approval'] {
    return copyState(this.#state.approval);
  }
  get original(): TimeEntryState['original'] {
    return copyState(this.#state.original);
  }
  get addedBySm(): TimeEntryState['addedBySm'] {
    return this.#state.addedBySm;
  }
  get editedBySm(): TimeEntryState['editedBySm'] {
    return this.#state.editedBySm;
  }
  get pendingChange(): TimeEntryState['pendingChange'] {
    return this.#state.pendingChange;
  }
  get deletedAt(): TimeEntryState['deletedAt'] {
    return copyState(this.#state.deletedAt);
  }
  get deletedBy(): TimeEntryState['deletedBy'] {
    return this.#state.deletedBy;
  }
  get version(): TimeEntryState['version'] {
    return this.#state.version;
  }

  private constructor(state: TimeEntryState) {
    this.#state = copyState(state);
  }
  static reconstitute(state: TimeEntryState): TimeEntry {
    return new TimeEntry(state);
  }
  static create(state: TimeEntryState): TimeEntry {
    return new TimeEntry(state);
  }
  toSnapshot(): TimeEntryState {
    return copyState(this.#state);
  }

  static requireTaskDuration(
    input: Pick<TimeEntryState, 'taskId' | 'durationMinutes'>,
  ): void {
    if (!input.taskId) fail('TASK_REQUIRED');
    requireQuarterHours(input.durationMinutes);
  }
  static requireNotFuture(workDate: string, today: string): void {
    if (workDate > today) fail('FUTURE_WORK_DATE');
  }
  static requireDailyLimit(
    entries: TimeEntry[],
    minutes: number,
    excludeId?: string,
  ): void {
    const others = entries.filter(
      (entry) => !entry.deletedAt && entry.id !== excludeId,
    );
    if (sumMinutes(others) + minutes > MAX_ENTRY_MINUTES)
      fail('DAILY_LIMIT_EXCEEDED');
  }
  requireMemberOwned(actor: Actor): void {
    if (this.userId !== actor.userId) fail('TIME_ENTRY_NOT_FOUND');
    if (isReviewedBySm(this)) fail('ENTRY_REVIEWED_BY_SM');
  }
  reviseByMember(
    patch: Partial<
      Pick<
        TimeEntryState,
        'taskId' | 'workDate' | 'durationMinutes' | 'note' | 'billable'
      >
    >,
    now: Date,
  ): TimeEntry {
    const merged = { ...this.toSnapshot(), ...patch };
    return TimeEntry.reconstitute({
      ...merged,
      original: snapshotOf(merged),
      weekStart: weekOf(merged.workDate),
      updatedAt: now,
      version: (this.version ?? 1) + 1,
    });
  }
  reviseByReviewer(
    patch: Partial<
      Pick<
        TimeEntryState,
        'taskId' | 'workDate' | 'durationMinutes' | 'note' | 'billable'
      >
    >,
    now: Date,
  ): TimeEntry {
    return TimeEntry.reconstitute({
      ...this.toSnapshot(),
      ...patch,
      updatedAt: now,
      version: (this.version ?? 1) + 1,
      original: this.original ?? (this.addedBySm ? null : snapshotOf(this)),
      editedBySm: true,
      pendingChange: Boolean(this.approval),
    });
  }
  deleteByReviewer(actorId: string, now: Date): TimeEntry {
    const next = this.reviseByReviewer({}, now).toSnapshot();
    next.deletedAt = now;
    next.deletedBy = actorId;
    delete next.idempotencyKey;
    return TimeEntry.reconstitute(next);
  }
  approve(actorId: string, approvedAt: Date, now: Date): TimeEntry {
    return TimeEntry.reconstitute({
      ...this.toSnapshot(),
      approval: {
        approvedAt,
        approvedBy: actorId,
        approvedMinutes: this.deletedAt ? 0 : this.durationMinutes,
      },
      pendingChange: false,
      updatedAt: now,
      version: (this.version ?? 1) + 1,
    });
  }
}

export interface TimesheetState {
  id: string;
  projectId: string;
  weekStart: string;
  status: TimesheetStatus;
  round?: number;
  includeApproved?: boolean;
  roundEntryIds?: readonly string[];
  /** The project manager who submitted it. */
  submittedBy?: string;
  submittedAt?: Date;
  reviewedBy?: string;
  reviewedAt?: Date;
  reviewNote?: string;
  /** Request id of the current approval round, recorded on approval_request.created. */
  currentApprovalRequestId?: string;
  /** Durable set of approval request ids already decided for this sheet. */
  decidedRequestIds?: readonly string[];
  /** Request id of the budget reservation currently attached (blocks SM edits). */
  reservationRequestId?: string;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

export class Timesheet {
  readonly #state: TimesheetState;

  get id(): TimesheetState['id'] {
    return this.#state.id;
  }
  get projectId(): TimesheetState['projectId'] {
    return this.#state.projectId;
  }
  get weekStart(): TimesheetState['weekStart'] {
    return this.#state.weekStart;
  }
  get status(): TimesheetState['status'] {
    return this.#state.status;
  }
  get round(): TimesheetState['round'] {
    return this.#state.round;
  }
  get includeApproved(): TimesheetState['includeApproved'] {
    return this.#state.includeApproved;
  }
  get roundEntryIds(): TimesheetState['roundEntryIds'] {
    return copyState(this.#state.roundEntryIds);
  }
  get submittedBy(): TimesheetState['submittedBy'] {
    return this.#state.submittedBy;
  }
  get submittedAt(): TimesheetState['submittedAt'] {
    return copyState(this.#state.submittedAt);
  }
  get reviewedBy(): TimesheetState['reviewedBy'] {
    return this.#state.reviewedBy;
  }
  get reviewedAt(): TimesheetState['reviewedAt'] {
    return copyState(this.#state.reviewedAt);
  }
  get reviewNote(): TimesheetState['reviewNote'] {
    return this.#state.reviewNote;
  }
  get currentApprovalRequestId(): TimesheetState['currentApprovalRequestId'] {
    return this.#state.currentApprovalRequestId;
  }
  get decidedRequestIds(): TimesheetState['decidedRequestIds'] {
    return copyState(this.#state.decidedRequestIds);
  }
  get reservationRequestId(): TimesheetState['reservationRequestId'] {
    return this.#state.reservationRequestId;
  }
  get createdAt(): TimesheetState['createdAt'] {
    return copyState(this.#state.createdAt);
  }
  get updatedAt(): TimesheetState['updatedAt'] {
    return copyState(this.#state.updatedAt);
  }
  get version(): TimesheetState['version'] {
    return this.#state.version;
  }

  private constructor(state: TimesheetState) {
    this.#state = copyState(state);
  }
  static reconstitute(state: TimesheetState): Timesheet {
    return new Timesheet(state);
  }
  static create(state: TimesheetState): Timesheet {
    return new Timesheet(state);
  }
  toSnapshot(): TimesheetState {
    return copyState(this.#state);
  }

  static submit(
    stored: Timesheet | null,
    input: {
      id: string;
      projectId: string;
      weekStart: string;
      includeApproved: boolean;
      actor: Actor;
      project: ProjectFacts;
      entries: TimeEntry[];
      now: Date;
    },
  ): Timesheet {
    const {
      id,
      projectId,
      weekStart,
      includeApproved,
      actor,
      project,
      entries,
      now,
    } = input;
    // BT-D3: only the project manager submits; nobody reviews their own project (BT-D9).
    if (actor.userId !== project.managerId) fail('NOT_PROJECT_MANAGER');
    requireActive(project);
    requireUnlocked(stored?.status);
    transition(stored?.status ?? 'draft', 'submitted');
    const roundEntries = entries.filter((entry) =>
      eligibleForRound(entry, includeApproved),
    );
    if (!roundEntries.length) fail('TIMESHEET_EMPTY');
    return Timesheet.create({
      id,
      projectId,
      weekStart,
      status: 'submitted',
      round: (stored?.round ?? 0) + 1,
      includeApproved,
      roundEntryIds: roundEntries.map((entry) => entry.id),
      submittedBy: actor.userId,
      submittedAt: now,
      ...(stored?.decidedRequestIds?.length
        ? { decidedRequestIds: [...stored.decidedRequestIds] }
        : {}),
      createdAt: stored?.createdAt ?? now,
      updatedAt: now,
      version: (stored?.version ?? 0) + 1,
    });
  }
  canAcceptRequest(requestId: string): boolean {
    return (
      this.status === 'submitted' &&
      !this.decidedRequestIds?.includes(requestId) &&
      (!this.currentApprovalRequestId ||
        this.currentApprovalRequestId === requestId) &&
      (!this.reservationRequestId || this.reservationRequestId === requestId)
    );
  }
  requireReviewer(actor: Actor, project: ProjectFacts): void {
    if (!canReviewTimesheet(actor)) fail('FORBIDDEN');
    if (
      project.managerId === actor.userId ||
      project.members.some((member) => member.userId === actor.userId)
    )
      fail('REVIEWER_IS_PARTICIPANT');
    if (this.status !== 'submitted') fail('TIMESHEET_NOT_SUBMITTED');
  }
  requireEntry(entry: TimeEntry): void {
    if (
      entry.projectId !== this.projectId ||
      entry.weekStart !== this.weekStart
    )
      fail('TIME_ENTRY_NOT_FOUND');
    if (!belongsToRound(entry, this)) fail('ENTRY_OUTSIDE_ROUND');
  }
  requireInWeek(workDate: string): void {
    if (workDate < this.weekStart || workDate > addDays(this.weekStart, 6))
      fail('WORK_DATE_OUTSIDE_WEEK');
  }
  includeEntry(entryId: string): Timesheet {
    return Timesheet.reconstitute({
      ...this.toSnapshot(),
      roundEntryIds: [...(this.roundEntryIds ?? []), entryId],
      version: this.version + 1,
    });
  }
  roundBreakdown(entries: TimeEntry[]) {
    let unapprovedMinutes = 0,
      approvedMinutes = 0,
      currentApprovedMinutes = 0;
    for (const entry of entries.filter((entry) =>
      belongsToRound(entry, this),
    )) {
      const current = entry.deletedAt ? 0 : entry.durationMinutes;
      if (entry.approval) {
        approvedMinutes += entry.approval.approvedMinutes;
        currentApprovedMinutes += current;
      } else unapprovedMinutes += current;
    }
    return {
      unapprovedMinutes,
      approvedMinutes,
      currentApprovedMinutes,
      approvedDeltaMinutes: currentApprovedMinutes - approvedMinutes,
    };
  }
  decide(
    input: {
      requestId: string;
      decision: 'approved' | 'rejected' | 'changes_requested' | 'withdrawn';
      decidedBy: string;
      note?: string;
    },
    reviewedAt: Date,
    now: Date,
  ): Timesheet {
    const status: TimesheetStatus =
      input.decision === 'changes_requested' || input.decision === 'withdrawn'
        ? 'draft'
        : input.decision;
    transition(this.status, status);
    const next = {
      ...this.toSnapshot(),
      status,
      reviewedBy: input.decidedBy,
      reviewedAt,
      decidedRequestIds: this.decidedRequestIds?.includes(input.requestId)
        ? [...this.decidedRequestIds]
        : [...(this.decidedRequestIds ?? []), input.requestId],
      updatedAt: now,
      version: this.version + 1,
    };
    if (input.note !== undefined) next.reviewNote = input.note;
    else delete next.reviewNote;
    delete next.reservationRequestId;
    delete next.currentApprovalRequestId;
    return Timesheet.reconstitute(next);
  }
}

export type ReservationStatus = 'guarded' | 'held' | 'committed' | 'released';
export interface BudgetReservationState {
  requestId: string;
  projectId: string;
  timesheetId: string;
  subjectType?: 'timesheet' | 'project';
  reviewRound?: number;
  minutes: number;
  status: ReservationStatus;
  createdAt: Date;
  expiresAt: Date;
}

export class BudgetReservation {
  readonly #state: BudgetReservationState;

  get requestId(): BudgetReservationState['requestId'] {
    return this.#state.requestId;
  }
  get projectId(): BudgetReservationState['projectId'] {
    return this.#state.projectId;
  }
  get timesheetId(): BudgetReservationState['timesheetId'] {
    return this.#state.timesheetId;
  }
  get minutes(): BudgetReservationState['minutes'] {
    return this.#state.minutes;
  }
  get status(): BudgetReservationState['status'] {
    return this.#state.status;
  }
  get createdAt(): BudgetReservationState['createdAt'] {
    return copyState(this.#state.createdAt);
  }
  get expiresAt(): BudgetReservationState['expiresAt'] {
    return copyState(this.#state.expiresAt);
  }

  private constructor(state: BudgetReservationState) {
    this.#state = copyState(state);
  }
  static reconstitute(state: BudgetReservationState): BudgetReservation {
    return new BudgetReservation(state);
  }
  static create(state: BudgetReservationState): BudgetReservation {
    return new BudgetReservation(state);
  }
  toSnapshot(): BudgetReservationState {
    return copyState(this.#state);
  }

  get id(): string {
    return this.requestId;
  }
  hold(): BudgetReservation {
    return BudgetReservation.reconstitute({
      ...this.toSnapshot(),
      status: 'held',
    });
  }
  guard(): BudgetReservation {
    return BudgetReservation.reconstitute({
      ...this.toSnapshot(),
      status: 'guarded',
      minutes: 0,
    });
  }
  canSettle(to: 'committed' | 'released'): boolean {
    return (
      this.status === 'held' || (to === 'released' && this.status === 'guarded')
    );
  }
  settle(to: 'committed' | 'released'): BudgetReservation | null {
    return this.canSettle(to)
      ? BudgetReservation.reconstitute({ ...this.toSnapshot(), status: to })
      : null;
  }
  commitWithoutHold(): BudgetReservation {
    return BudgetReservation.reconstitute({
      ...this.toSnapshot(),
      status: 'committed',
    });
  }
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
    submitted: ['approved', 'rejected', 'draft'],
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
