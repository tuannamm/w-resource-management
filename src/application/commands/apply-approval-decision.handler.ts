import type { Timesheet } from '../../domain/time-tracking/time-tracking';
import {
  noopListViewProjector,
  type ListViewProjector,
  type TaskListViewReader,
} from '../ports/list-views.ports';
import type {
  Clock as ResourceClock,
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { TaskCompletionPublisher } from '../ports/task-completion.ports';
import { saveTask } from '../resource-support';
import {
  noopWarningLogger,
  type BudgetRepository,
  type Clock as TimeTrackingClock,
  type SafeWarningLogger,
  type TimeTrackingRepository,
} from '../time-tracking/ports';
import {
  roundEntries,
  sheetMinutes,
} from '../time-tracking/review-command.handlers';

export type ApprovalDecisionKind = 'approved' | 'rejected';

export interface ApprovalDecisionInput {
  decision: ApprovalDecisionKind;
  requestId: string;
  subject: { type: string; id: string };
  decidedBy: string;
  occurredAt: string;
  note?: string;
  auto?: boolean;
}

export type ApprovalDecisionOutcome = 'applied' | 'ignored';

function createApprovalProjectLockConflictError(): Error {
  const error = new Error(
    'Project changed concurrently while applying approval decision',
  ) as Error & { errorLabels: string[] };
  error.name = 'ProjectTaskLockConflictError';
  error.errorLabels = ['TransientTransactionError'];
  return error;
}

export class ApplyApprovalDecisionHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly resourceClock: ResourceClock,
    private readonly taskCompletionEvents: TaskCompletionPublisher,
    private readonly timeTracking: TimeTrackingRepository,
    private readonly timeTrackingClock: TimeTrackingClock,
    private readonly listViews: ListViewProjector = noopListViewProjector,
    private readonly taskViews?: Pick<TaskListViewReader, 'findById'>,
    private readonly budget?: BudgetRepository,
    private readonly logger: SafeWarningLogger = noopWarningLogger,
  ) {}

  async execute(
    input: ApprovalDecisionInput,
  ): Promise<ApprovalDecisionOutcome> {
    if (input.subject.type === 'timesheet') {
      return this.applyTimesheetDecision(input);
    }
    if (input.subject.type === 'task') {
      return this.applyTaskDecision(input);
    }
    return 'ignored';
  }

  private async applyTimesheetDecision(
    input: ApprovalDecisionInput,
  ): Promise<ApprovalDecisionOutcome> {
    const sheet = await this.timeTracking.sheet(input.subject.id);
    if (!sheet || sheet.status !== 'submitted') return 'ignored';
    if (sheet.decidedRequestIds?.includes(input.requestId)) return 'ignored';
    if (
      sheet.currentApprovalRequestId &&
      sheet.currentApprovalRequestId !== input.requestId
    ) {
      return 'ignored';
    }
    if (
      sheet.reservationRequestId &&
      sheet.reservationRequestId !== input.requestId
    ) {
      return 'ignored';
    }
    const parsedOccurredAt = new Date(input.occurredAt);
    const reviewedAt = Number.isNaN(parsedOccurredAt.getTime())
      ? this.timeTrackingClock.now()
      : parsedOccurredAt;
    if (this.budget) {
      const settled = await this.settleBudget(sheet, input);
      if (!settled) return 'ignored';
    }
    if (input.decision === 'approved') {
      for (const entry of await roundEntries(this.timeTracking, sheet)) {
        await this.timeTracking.updateEntry(
          {
            ...entry,
            approval: {
              approvedAt: reviewedAt,
              approvedBy: input.decidedBy,
              approvedMinutes: entry.deletedAt ? 0 : entry.durationMinutes,
            },
            pendingChange: false,
            updatedAt: this.timeTrackingClock.now(),
            version: (entry.version ?? 1) + 1,
          },
          entry.version ?? 1,
        );
      }
    }
    const decidedRequestIds = sheet.decidedRequestIds?.includes(input.requestId)
      ? [...sheet.decidedRequestIds]
      : [...(sheet.decidedRequestIds ?? []), input.requestId];
    const next: Timesheet = {
      ...sheet,
      status: input.decision,
      reviewedBy: input.decidedBy,
      reviewedAt,
      decidedRequestIds,
      updatedAt: this.timeTrackingClock.now(),
      version: sheet.version + 1,
    };
    if (input.note !== undefined) {
      next.reviewNote = input.note;
    } else {
      delete next.reviewNote;
    }
    delete next.reservationRequestId;
    delete next.currentApprovalRequestId;
    await this.timeTracking.saveSheet(next, sheet.version);
    return 'applied';
  }

  /**
   * Approved hours move reserved -> consumed in this same transaction (or reuse
   * an already-committed hold); rejections release held reservations. When a hold
   * existed but was released, never bypass capacity checks via commitWithoutHold.
   * When NO hold ever existed (pre-check not configured), record hours and log
   * a safe warning.
   */
  private async settleBudget(
    sheet: Timesheet,
    input: ApprovalDecisionInput,
  ): Promise<boolean> {
    const budget = this.budget!;
    const held = await budget.reservation(input.requestId);
    if (held && held.timesheetId !== sheet.id) return false;
    if (input.decision === 'rejected') {
      if (held?.status === 'held' || held?.status === 'guarded')
        await budget.release(input.requestId);
      return true;
    }
    if (held?.status === 'held') {
      await budget.commit(input.requestId);
      return true;
    }
    if (held?.status === 'committed') return true;
    const minutes = await sheetMinutes(this.timeTracking, sheet);
    const now = this.timeTrackingClock.now();
    if (held?.status === 'released' && minutes > 0) {
      const reacquired = await budget.reserve({
        requestId: input.requestId,
        projectId: sheet.projectId,
        timesheetId: sheet.id,
        minutes,
        status: 'held',
        createdAt: now,
        expiresAt: now,
      });
      if (!reacquired.ok) {
        this.logger.warn(
          `Timesheet approval left unapplied after budget hold release; insufficient budget requestId=${input.requestId} timesheetId=${sheet.id} projectId=${sheet.projectId} requestedMinutes=${minutes}`,
        );
        return false;
      }
      await budget.commit(input.requestId);
      return true;
    }
    if (minutes > 0)
      this.logger.warn(
        `Approving timesheet without prior budget hold (pre-check not configured) requestId=${input.requestId} timesheetId=${sheet.id} projectId=${sheet.projectId} minutes=${minutes}`,
      );
    await budget.commitWithoutHold({
      requestId: input.requestId,
      projectId: sheet.projectId,
      timesheetId: sheet.id,
      minutes,
      status: 'committed',
      createdAt: now,
      expiresAt: now,
    });
    return true;
  }

  private async applyTaskDecision(
    input: ApprovalDecisionInput,
  ): Promise<ApprovalDecisionOutcome> {
    const task = await this.tasks.find(input.subject.id);
    if (!task || task.status !== 'in_review') return 'ignored';
    const project = await this.projects.find(task.projectId);
    if (!project || project.status !== 'active') return 'ignored';
    if (this.taskViews) {
      const view = await this.taskViews.findById(task.id);
      if (
        view?.decidedRequestIds?.includes(input.requestId) ||
        (view?.approval?.pending === true &&
          view.approval.requestId &&
          view.approval.requestId !== input.requestId)
      ) {
        return 'ignored';
      }
    }
    const locked = await this.projects.lockActiveForTask(project.id, {
      expectedVersion: project.version,
    });
    if (!locked) {
      throw createApprovalProjectLockConflictError();
    }
    if (input.decision === 'approved') {
      task.status = 'done';
      task.reviewedBy = input.decidedBy;
      task.reviewedAt = input.occurredAt;
      if (input.note !== undefined) {
        task.reviewNote = input.note;
      } else {
        delete task.reviewNote;
      }
      await saveTask(this.tasks, this.resourceClock, task);
      await this.listViews.onTaskApprovalDecisionApplied({
        task,
        previousStatus: 'in_review',
        requestId: input.requestId,
      });
      await this.taskCompletionEvents.publish({
        taskId: task.id,
        projectId: task.projectId,
        taskTitle: task.title,
        projectName: project.name,
        completedBy: input.decidedBy,
        completedAt: task.updatedAt,
      });
      return 'applied';
    }
    task.status = 'in_progress';
    task.reviewedBy = input.decidedBy;
    task.reviewedAt = input.occurredAt;
    if (input.note !== undefined) {
      task.reviewNote = input.note;
    } else {
      delete task.reviewNote;
    }
    await saveTask(this.tasks, this.resourceClock, task);
    await this.listViews.onTaskApprovalDecisionApplied({
      task,
      previousStatus: 'in_review',
      requestId: input.requestId,
    });
    return 'applied';
  }
}
