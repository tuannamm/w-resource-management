import {
  budgetImpact,
  BudgetReservation,
} from '../../domain/time-tracking/time-tracking';
import type { TransactionRunner } from '../ports/task-completion.ports';
import {
  noopWarningLogger,
  type ApprovalRequestStatus,
  type ApprovalRequestStatusPort,
  type BudgetRepository,
  type Clock,
  type SafeWarningLogger,
  type TimeTrackingRepository,
} from './ports';
import { sheetMinutes } from './review-command.handlers';
import { ReserveBudgetCommand } from './time-tracking.commands';

export type ReserveBudgetReason =
  'BUDGET_EXCEEDED' | 'TIMESHEET_NOT_SUBMITTED' | 'NOT_FOUND';

export interface ReserveBudgetDetails {
  projectId: string;
  budgetMinutes: number;
  consumedMinutes: number;
  reservedMinutes: number;
  requestedMinutes: number;
  shortfallMinutes: number;
}

export interface ReserveBudgetResult {
  allowed: boolean;
  reason?: ReserveBudgetReason;
  details?: ReserveBudgetDetails;
}

/** Thrown inside the transaction to roll back a refused reservation. */
class ReservationRefused extends Error {
  constructor(readonly result: ReserveBudgetResult) {
    super('Reservation refused');
  }
}

export const DEFAULT_RESERVATION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Pre-approval check (BT-D6/D7): holds the timesheet's hours against the
 * project budget before the approval is finalised. Atomic per project, so two
 * SMs approving at once can never push consumed + reserved over the budget,
 * and idempotent per approval request id so retries never hold twice.
 */
export class ReserveBudgetHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly budget: BudgetRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly ttlMs: number = DEFAULT_RESERVATION_TTL_MS,
  ) {}

  async execute({
    requestId,
    timesheetId,
  }: ReserveBudgetCommand): Promise<ReserveBudgetResult> {
    try {
      return await this.uow.run(() => this.reserve(requestId, timesheetId));
    } catch (error) {
      if (error instanceof ReservationRefused) return error.result;
      throw error;
    }
  }

  private async reserve(
    requestId: string,
    timesheetId: string,
  ): Promise<ReserveBudgetResult> {
    const sheet = await this.repository.sheet(timesheetId);
    if (!sheet || (sheet.status === 'draft' && sheet.version === 0))
      return { allowed: false, reason: 'NOT_FOUND' };
    if (sheet.status !== 'submitted')
      return { allowed: false, reason: 'TIMESHEET_NOT_SUBMITTED' };
    if (sheet.decidedRequestIds?.includes(requestId))
      return { allowed: false, reason: 'TIMESHEET_NOT_SUBMITTED' };
    if (
      sheet.currentApprovalRequestId &&
      sheet.currentApprovalRequestId !== requestId
    )
      return { allowed: false, reason: 'TIMESHEET_NOT_SUBMITTED' };
    if (
      sheet.reservationRequestId &&
      sheet.reservationRequestId !== requestId
    ) {
      // Never release an active or expired hold blindly by time.
      return { allowed: false, reason: 'TIMESHEET_NOT_SUBMITTED' };
    }
    const existing = await this.budget.reservation(requestId);
    // A retry (or the second SM on the same request) is answered from the hold.
    if (existing && existing.status !== 'released') {
      if (existing.timesheetId !== timesheetId)
        return { allowed: false, reason: 'NOT_FOUND' };
      return { allowed: true };
    }
    const minutes = await sheetMinutes(this.repository, sheet);
    // Blocks SM edits from here on; also serialises against one in flight.
    if (!(await this.repository.attachReservation(sheet.id, requestId)))
      throw new ReservationRefused({
        allowed: false,
        reason: 'TIMESHEET_NOT_SUBMITTED',
      });
    const now = this.clock.now();
    const reservation = BudgetReservation.create({
      requestId,
      projectId: sheet.projectId,
      timesheetId: sheet.id,
      minutes,
      status: 'held',
      createdAt: now,
      expiresAt: new Date(now.getTime() + this.ttlMs),
    });
    if (minutes <= 0) {
      await this.budget.recordGuard(reservation);
      return { allowed: true };
    }
    const outcome = await this.budget.reserve(reservation);
    if (outcome.ok) return { allowed: true };
    const impact = budgetImpact(outcome.snapshot, sheet.id, minutes);
    throw new ReservationRefused({
      allowed: false,
      reason: 'BUDGET_EXCEEDED',
      details: {
        projectId: impact.projectId,
        budgetMinutes: impact.budgetMinutes ?? 0,
        consumedMinutes: impact.consumedMinutes,
        reservedMinutes: impact.reservedMinutes,
        requestedMinutes: impact.requestedMinutes,
        shortfallMinutes: impact.shortfallMinutes,
      },
    });
  }
}

/**
 * Cleanup job body: checks authoritative approval status for holds and guards
 * past TTL. Approved positive holds commit; rejected/not_found records release.
 * Pending/unavailable records stay, and approved guards await the decision event.
 */
export class ReleaseExpiredReservationsHandler {
  private projectReconciler?: (
    requestId: string,
    status:
      'approved' | 'rejected' | 'changes_requested' | 'withdrawn' | 'not_found',
  ) => Promise<boolean>;
  setProjectReconciler(
    reconcile: NonNullable<
      ReleaseExpiredReservationsHandler['projectReconciler']
    >,
  ): void {
    this.projectReconciler = reconcile;
  }
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly budget: BudgetRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly approvalStatus: ApprovalRequestStatusPort,
    private readonly logger: SafeWarningLogger = noopWarningLogger,
    private readonly batchSize = 100,
  ) {}

  async execute(): Promise<number> {
    let settled = 0;
    let skip = 0;
    for (;;) {
      const ids = await this.budget.expiredHeld(
        this.clock.now(),
        this.batchSize,
        skip,
      );
      let keptInBatch = 0;
      for (const id of ids) {
        let status: ApprovalRequestStatus;
        try {
          status = await this.approvalStatus.status(id);
        } catch {
          this.logger.warn(
            `Approval status lookup failed for expired reservation requestId=${id}; keeping hold`,
          );
          keptInBatch++;
          continue;
        }
        if (status === 'pending') {
          keptInBatch++;
          continue;
        }
        if (
          (await this.budget.reservation(id))?.toSnapshot().subjectType ===
          'project'
        ) {
          if (
            this.projectReconciler &&
            (await this.projectReconciler(id, status))
          )
            settled++;
          else keptInBatch++;
          continue;
        }
        if (status === 'approved') {
          const committed = await this.uow.run(async () => {
            // A nonpositive round must apply its signed delta with entry approvals.
            // Keep its guard until that decision event arrives.
            if ((await this.budget.reservation(id))?.status === 'guarded')
              return 'kept';
            const reservation = await this.budget.commit(id);
            return reservation ? 'committed' : 'gone';
          });
          if (committed === 'committed') settled++;
          if (committed === 'kept') keptInBatch++;
          continue;
        }
        const released = await this.uow.run(async () => {
          const reservation = await this.budget.release(id);
          if (!reservation) return false;
          await this.repository.clearReservation(
            reservation.timesheetId,
            reservation.requestId,
          );
          return true;
        });
        if (released) settled++;
      }
      skip += keptInBatch;
      if (ids.length < this.batchSize) return settled;
    }
  }
}
