import type {
  BudgetReservation,
  BudgetSnapshot,
  ProjectFacts,
  TimeEntry,
  Timesheet,
  TimesheetStatus,
} from '../../domain/time-tracking/time-tracking';
import type { Page, PageRequest } from '../ports/resource.ports';

export abstract class Clock {
  abstract now(): Date;
  abstract today(): string;
}
export abstract class ProjectFactsPort {
  abstract project(id: string): Promise<ProjectFacts | null>;
  abstract taskBelongsTo(taskId: string, projectId: string): Promise<boolean>;
}
export interface EntryFilter {
  userId?: string;
  projectId?: string;
  from: string;
  to: string;
  /** Audit views also show rows an SM removed during review. */
  includeDeleted?: boolean;
}
export interface MyEntryPageFilter extends PageRequest {
  from: string;
  to: string;
}
export interface ProjectEntryPageFilter extends PageRequest {
  from: string;
  to: string;
  userId?: string;
}
export interface SheetFilter extends PageRequest {
  projectId: string;
  status?: TimesheetStatus;
  weekStart?: string;
}
// Every read excludes entries an SM removed during review (`deletedAt` set).
export abstract class TimeTrackingRepository {
  abstract entry(id: string): Promise<TimeEntry | null>;
  abstract entries(filter: EntryFilter): Promise<TimeEntry[]>;
  abstract listMyEntries(
    userId: string,
    filter: MyEntryPageFilter,
  ): Promise<Page<TimeEntry>>;
  abstract listProjectEntries(
    projectId: string,
    filter: ProjectEntryPageFilter,
  ): Promise<Page<TimeEntry>>;
  abstract idempotentEntry(
    userId: string,
    key: string,
  ): Promise<TimeEntry | null>;
  abstract createEntry(entry: TimeEntry): Promise<TimeEntry>;
  /**
   * Updates the entry by id; when `expectedVersion` is provided, rejects stale
   * writes. Also used to soft-delete and settle approved deletions.
   */
  abstract updateEntry(
    entry: TimeEntry,
    expectedVersion?: number,
  ): Promise<void>;
  /**
   * Same guarantee as updateEntry for many entries; a stale version fails the
   * whole call. Needs a transaction to be all-or-nothing.
   */
  async updateEntries(
    updates: readonly { entry: TimeEntry; expectedVersion: number }[],
  ): Promise<void> {
    for (const { entry, expectedVersion } of updates)
      await this.updateEntry(entry, expectedVersion);
  }
  abstract deleteEntry(
    id: string,
    userId: string,
    expectedVersion?: number,
  ): Promise<void>;
  /**
   * Conditional write inside the member mutation transaction on the
   * `(projectId, weekStart)` timesheet guard document (inserting a `draft`
   * guard if absent), failing with `TIMESHEET_LOCKED` if `submitted`.
   */
  abstract lockWeekForMemberWrite(
    projectId: string,
    weekStart: string,
    now: Date,
    newSheetId: string,
  ): Promise<void>;
  abstract sheetForWeek(
    projectId: string,
    weekStart: string,
  ): Promise<Timesheet | null>;
  abstract sheet(id: string): Promise<Timesheet | null>;
  abstract sheets(filter: SheetFilter): Promise<Page<Timesheet>>;
  /** Member and reviewer write path: refused unless the project is active. */
  abstract saveSheet(sheet: Timesheet, expectedVersion: number): Promise<void>;
  /** Records an approval decision, which must apply whatever the project status. */
  abstract saveDecidedSheet(
    sheet: Timesheet,
    expectedVersion: number,
  ): Promise<void>;
  /**
   * Records `currentApprovalRequestId` on a `submitted` sheet when an
   * `approval_request.created` event for that round is consumed.
   */
  abstract attachApprovalRequest(
    sheetId: string,
    requestId: string,
  ): Promise<boolean>;
  /**
   * Serialises SM edits against budget reservation: touches the sheet only
   * while it is `submitted` and has no reservation attached. Must run inside
   * the same transaction as the entry write.
   */
  abstract lockSheetForEdit(sheetId: string): Promise<boolean>;
  /**
   * Attaches `requestId` to a `submitted` sheet (same transaction as the
   * reservation). Returns false when the sheet is not submitted.
   */
  abstract attachReservation(
    sheetId: string,
    requestId: string,
  ): Promise<boolean>;
  abstract clearReservation(sheetId: string, requestId: string): Promise<void>;
}

export type ReserveOutcome =
  | { ok: true; reservation: BudgetReservation }
  | { ok: false; snapshot: BudgetSnapshot };

export abstract class BudgetRepository {
  abstract snapshot(projectId: string): Promise<BudgetSnapshot | null>;
  abstract reservation(requestId: string): Promise<BudgetReservation | null>;
  /**
   * Atomically holds `minutes` when consumed + reserved + minutes fits the
   * budget (always when the project has none). Idempotent per request id: a
   * held or committed reservation is returned as is. Needs a transaction.
   */
  abstract reserve(reservation: BudgetReservation): Promise<ReserveOutcome>;
  /** Persists an expiring zero-minute guard without changing budget counters. */
  abstract recordGuard(reservation: BudgetReservation): Promise<void>;
  /** held -> committed, reserved -= m and consumed += m. Needs a transaction. */
  abstract commit(requestId: string): Promise<BudgetReservation | null>;
  /** held/guarded -> released; only held minutes are returned. Needs a transaction. */
  abstract release(requestId: string): Promise<BudgetReservation | null>;
  /**
   * Fallback for an approval that arrives without a held reservation (check
   * not configured, or the hold expired): records the hours as consumed.
   */
  abstract commitWithoutHold(reservation: BudgetReservation): Promise<void>;
  abstract heldForTimesheet(timesheetId: string): Promise<BudgetReservation[]>;
  /** Expired held reservations and zero-minute guards, for status reconciliation. */
  abstract expiredHeld(
    now: Date,
    limit: number,
    skip?: number,
  ): Promise<string[]>;
}

export type ApprovalRequestStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'changes_requested'
  | 'withdrawn'
  | 'not_found';

export abstract class ApprovalRequestStatusPort {
  abstract status(requestId: string): Promise<ApprovalRequestStatus>;
}

export interface SafeWarningLogger {
  warn(message: string): void;
}

export const noopWarningLogger: SafeWarningLogger = {
  warn: () => undefined,
};

/** Allocates the per-project approval revision a new approval scope needs. */
export abstract class ApprovalRevisionPort {
  abstract nextApprovalRevision(projectId: string): Promise<number>;
}

export abstract class IdGenerator {
  abstract next(): string;
}

export interface UserLabelSnapshot {
  readonly label: string | null;
  readonly profileVersion: number;
}

export abstract class UserLabelReaderPort {
  abstract readLabel(userId: string): Promise<string | null>;
  abstract readLabelSnapshot(userId: string): Promise<UserLabelSnapshot>;
}
