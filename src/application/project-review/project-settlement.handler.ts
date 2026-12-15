import type { ProjectRepository } from '../ports/resource.ports';
import type {
  ProjectReviewPublisher,
  ProjectReviewRepository,
} from '../ports/project-review.ports';
import type { ListViewProjector } from '../ports/list-views.ports';
import type { TransactionRunner } from '../ports/task-completion.ports';
import type {
  ApprovalDecisionInput,
  ApprovalDecisionOutcome,
} from '../commands/apply-approval-decision.handler';
import type {
  BudgetRepository,
  Clock,
  SafeWarningLogger,
  TimeTrackingRepository,
} from '../time-tracking/ports';
import { noopWarningLogger } from '../time-tracking/ports';
import type {
  Project,
  ProjectDecisionReasonCode,
} from '../../domain/project/project';
import { BudgetReservation } from '../../domain/time-tracking/time-tracking';
import { fail, saveProject } from '../resource-support';
import { projectRow } from '../facts/resource-facts';
import { projectDelta, projectReviewFact } from './project-review.handlers';
import {
  DEFAULT_RESERVATION_TTL_MS,
  type ReserveBudgetDetails,
} from '../time-tracking/budget.handlers';

export interface ProjectReserveResult {
  allowed: boolean;
  reason?: 'NOT_FOUND' | 'PROJECT_NOT_SUBMITTED' | 'BUDGET_EXCEEDED';
  details?: ReserveBudgetDetails;
}
class Refused extends Error {
  constructor(readonly result: ProjectReserveResult) {
    super('Project reservation refused');
  }
}

export const PROJECT_REVIEW_SYSTEM_ACTOR = 'system:project-review';

export class ProjectSettlementHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly review: ProjectReviewRepository,
    private readonly entries: TimeTrackingRepository,
    private readonly budget: BudgetRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly events: ProjectReviewPublisher,
    private readonly listViews: ListViewProjector,
    private readonly ttlMs = DEFAULT_RESERVATION_TTL_MS,
    private readonly logger: SafeWarningLogger = noopWarningLogger,
  ) {}
  async created(projectId: string, requestId: string): Promise<void> {
    const project = await this.projects.find(projectId);
    if (!project || project.status !== 'submitted') return;
    await this.review.bindRequest(projectId, project.reviewRound, requestId);
  }
  async reserve(
    requestId: string,
    projectId: string,
  ): Promise<ProjectReserveResult> {
    try {
      return await this.uow.run(async () => {
        const result = await this.hold(requestId, projectId);
        // Throwing rolls back the request and reservation attachment.
        if (!result.allowed) throw new Refused(result);
        return result;
      });
    } catch (error) {
      if (error instanceof Refused) return error.result;
      throw error;
    }
  }
  private async hold(
    requestId: string,
    projectId: string,
  ): Promise<ProjectReserveResult> {
    const project = await this.projects.find(projectId);
    if (!project) return { allowed: false, reason: 'NOT_FOUND' };
    if (
      project.status !== 'submitted' ||
      project.decidedRequestIds?.includes(requestId) ||
      (project.currentApprovalRequestId &&
        project.currentApprovalRequestId !== requestId) ||
      (project.reservationRequestId &&
        project.reservationRequestId !== requestId)
    )
      return { allowed: false, reason: 'PROJECT_NOT_SUBMITTED' };
    const existing = await this.budget.reservation(requestId);
    if (existing && existing.status !== 'released') {
      const state = existing.toSnapshot();
      return {
        allowed:
          state.subjectType === 'project' &&
          state.projectId === projectId &&
          state.reviewRound === project.reviewRound,
        ...(state.subjectType !== 'project' ||
        state.projectId !== projectId ||
        state.reviewRound !== project.reviewRound
          ? { reason: 'PROJECT_NOT_SUBMITTED' as const }
          : {}),
      };
    }
    if (
      !(await this.review.bindRequest(
        projectId,
        project.reviewRound,
        requestId,
      )) ||
      !(await this.review.attachReservation(
        projectId,
        project.reviewRound,
        requestId,
      ))
    )
      throw new Refused({ allowed: false, reason: 'PROJECT_NOT_SUBMITTED' });
    // The project guard serialises this snapshot with every review entry edit.
    const minutes = projectDelta(await this.review.entries(projectId));
    const now = this.clock.now();
    const reservation = BudgetReservation.create({
      requestId,
      projectId,
      timesheetId: projectId,
      subjectType: 'project',
      reviewRound: project.reviewRound,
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
    const s = outcome.snapshot;
    return {
      allowed: false,
      reason: 'BUDGET_EXCEEDED',
      details: {
        projectId,
        budgetMinutes: s.budgetMinutes ?? 0,
        consumedMinutes: s.consumedMinutes,
        reservedMinutes: s.reservedMinutes,
        requestedMinutes: minutes,
        shortfallMinutes: Math.max(
          0,
          s.consumedMinutes +
            s.reservedMinutes +
            minutes -
            (s.budgetMinutes ?? 0),
        ),
      },
    };
  }
  /** `reasonCode` marks a rejection the system raised instead of a reviewer. */
  async decide(
    input: ApprovalDecisionInput,
    reasonCode?: ProjectDecisionReasonCode,
  ): Promise<ApprovalDecisionOutcome> {
    return this.uow.run(async () => {
      let project = await this.projects.find(input.subject.id);
      if (
        !project ||
        project.status !== 'submitted' ||
        project.decidedRequestIds?.includes(input.requestId) ||
        (project.currentApprovalRequestId &&
          project.currentApprovalRequestId !== input.requestId) ||
        (project.reservationRequestId &&
          project.reservationRequestId !== input.requestId)
      )
        return 'ignored';
      if (input.decision === 'rejected' && !input.note?.trim())
        fail('VALIDATION_ERROR', 'Project rejection reason is required');
      if (
        !(await this.review.bindRequest(
          project.id,
          project.reviewRound,
          input.requestId,
        ))
      )
        return 'ignored';
      // PS-D3: completion needs a review by someone else. The approval service
      // auto-approves a requester who holds approvals:decide, which a stale
      // permission cache can let past the submit guard.
      if (
        input.decision === 'approved' &&
        (input.auto === true || input.decidedBy === project.submittedBy)
      ) {
        input = {
          ...input,
          decision: 'rejected',
          decidedBy: PROJECT_REVIEW_SYSTEM_ACTOR,
          note: 'Quản lý dự án không được tự duyệt dự án của mình; cần đổi quản lý dự án hoặc vai trò rồi nộp lại.',
        };
        reasonCode = 'SELF_APPROVAL_NOT_ALLOWED';
        this.logger.warn(
          `Project self-approval refused requestId=${input.requestId} projectId=${project.id}`,
        );
      }
      if (input.decision === 'approved') {
        const result = await this.hold(input.requestId, project.id);
        if (!result.allowed) {
          await this.abandonApproval(input, result);
          return 'applied';
        }
      }
      project = (await this.projects.find(project.id))!;
      const reservation = await this.budget.reservation(input.requestId);
      if (
        reservation &&
        (reservation.toSnapshot().subjectType !== 'project' ||
          reservation.projectId !== project.id ||
          reservation.toSnapshot().reviewRound !== project.reviewRound)
      )
        return 'ignored';
      const all = await this.review.entries(project.id);
      const settledMinutes = projectDelta(all);
      const now = this.clock.now();
      const at = Number.isNaN(Date.parse(input.occurredAt))
        ? now.toISOString()
        : input.occurredAt;
      if (input.decision === 'approved') {
        if (reservation?.status === 'held')
          await this.budget.commit(input.requestId);
        else if (reservation?.status !== 'committed')
          await this.budget.commitWithoutHold(
            BudgetReservation.create({
              requestId: input.requestId,
              projectId: project.id,
              timesheetId: project.id,
              subjectType: 'project',
              reviewRound: project.reviewRound,
              minutes: settledMinutes,
              status: 'committed',
              createdAt: now,
              expiresAt: now,
            }),
          );
        await this.entries.updateEntries(
          all.map((entry) => ({
            entry: entry.approve(input.decidedBy, new Date(at), now),
            expectedVersion: entry.version ?? 1,
          })),
        );
        project.markReviewApproved(
          project.reviewRound,
          input.decidedBy,
          at,
          input.note,
        );
      } else if (
        input.decision === 'changes_requested' ||
        input.decision === 'withdrawn'
      ) {
        await this.budget.release(input.requestId);
        project.returnFromReview(project.reviewRound);
      } else {
        await this.budget.release(input.requestId);
        project.markReviewRejected(
          project.reviewRound,
          input.decidedBy,
          at,
          input.note!,
          reasonCode,
        );
      }
      project.recordDecision(input.requestId);
      await saveProject(
        this.projects,
        { now: () => now.toISOString() },
        project,
      );
      await this.listViews.onProjectStatusChanged(project);
      const data = {
        ...projectRow(project),
        ...projectReviewFact(project, input.decidedBy),
        requestId: input.requestId,
        decidedBy: input.decidedBy,
      };
      if (input.decision === 'approved')
        await this.events.approved({ ...data, settledMinutes });
      else if (input.decision === 'rejected')
        await this.events.rejected({
          ...data,
          reason: input.note!,
          reasonCode: reasonCode ?? null,
        });
      return 'applied';
    });
  }
  /**
   * The approval is final in the approval service but cannot be settled here
   * (it skipped the budget precheck). Redelivery can never succeed, so end the
   * round: nothing is charged or stamped and the project returns to active with
   * the failure as its recorded rejection reason.
   */
  private async abandonApproval(
    input: ApprovalDecisionInput,
    refusal: ProjectReserveResult,
  ): Promise<void> {
    const project: Project = (await this.projects.find(input.subject.id))!;
    const now = this.clock.now().toISOString();
    // Shown as-is on the project page and in the notification.
    const shortfall = refusal.details?.shortfallMinutes;
    const reason = `Hệ thống không thể quyết toán budget khi duyệt dự án${
      shortfall ? ` (budget còn thiếu ${shortfall} phút)` : ''
    }; vui lòng điều chỉnh giờ và nộp lại.`;
    project.markReviewRejected(
      project.reviewRound,
      input.decidedBy,
      now,
      reason,
      'SETTLEMENT_FAILED',
    );
    project.recordDecision(input.requestId);
    await saveProject(this.projects, { now: () => now }, project);
    await this.listViews.onProjectStatusChanged(project);
    await this.events.rejected({
      ...projectRow(project),
      ...projectReviewFact(project, input.decidedBy),
      requestId: input.requestId,
      decidedBy: input.decidedBy,
      reason,
      reasonCode: 'SETTLEMENT_FAILED',
    });
    this.logger.warn(
      `Project approval could not be settled; returned to active requestId=${input.requestId} projectId=${project.id} reason=${refusal.reason}`,
    );
  }
  /** Called by the shared cleanup job only after authoritative status lookup. */
  async reconcile(
    requestId: string,
    status:
      'approved' | 'rejected' | 'changes_requested' | 'withdrawn' | 'not_found',
  ): Promise<boolean> {
    const reservation = await this.budget.reservation(requestId);
    if (!reservation || reservation.toSnapshot().subjectType !== 'project')
      return false;
    const project = await this.projects.find(reservation.projectId);
    if (
      !project ||
      project.reviewRound !== reservation.toSnapshot().reviewRound ||
      project.status !== 'submitted'
    )
      return false;
    // Commit confirmed positive holds like timesheets; entry stamps and decision metadata await the event.
    if (status === 'approved') {
      if (reservation.status !== 'held') return false;
      return this.uow.run(async () =>
        Boolean(await this.budget.commit(requestId)),
      );
    }
    if (status === 'changes_requested' || status === 'withdrawn') {
      return (
        (await this.decide({
          subject: { type: 'project', id: project.id },
          requestId,
          decision: status,
          decidedBy: 'system:reservation-cleanup',
          occurredAt: this.clock.now().toISOString(),
        })) === 'applied'
      );
    }
    // The note is shown as-is on the project page and in the notification.
    const [reasonCode, note] =
      status === 'not_found'
        ? ([
            'APPROVAL_EXPIRED',
            'Yêu cầu duyệt đã hết hạn hoặc không còn tồn tại; vui lòng nộp lại.',
          ] as const)
        : (['APPROVAL_REJECTED', 'Yêu cầu duyệt đã bị từ chối.'] as const);
    const outcome = await this.decide(
      {
        subject: { type: 'project', id: project.id },
        requestId,
        decision: 'rejected',
        decidedBy: 'system:reservation-cleanup',
        occurredAt: this.clock.now().toISOString(),
        note,
      },
      reasonCode,
    );
    return outcome === 'applied';
  }
}
