import type { Timesheet } from '../../domain/time-tracking/time-tracking';
import type {
  Clock as ResourceClock,
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { TaskCompletionPublisher } from '../ports/task-completion.ports';
import { saveTask } from '../resource-support';
import type {
  Clock as TimeTrackingClock,
  TimeTrackingRepository,
} from '../time-tracking/ports';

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

export class ApplyApprovalDecisionHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly resourceClock: ResourceClock,
    private readonly taskCompletionEvents: TaskCompletionPublisher,
    private readonly timeTracking: TimeTrackingRepository,
    private readonly timeTrackingClock: TimeTrackingClock,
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
    const parsedOccurredAt = new Date(input.occurredAt);
    const reviewedAt = Number.isNaN(parsedOccurredAt.getTime())
      ? this.timeTrackingClock.now()
      : parsedOccurredAt;
    const next: Timesheet = {
      ...sheet,
      status: input.decision,
      reviewedBy: input.decidedBy,
      reviewedAt,
      updatedAt: this.timeTrackingClock.now(),
      version: sheet.version + 1,
    };
    if (input.note !== undefined) {
      next.reviewNote = input.note;
    } else {
      delete next.reviewNote;
    }
    await this.timeTracking.saveSheet(next, sheet.version);
    return 'applied';
  }

  private async applyTaskDecision(
    input: ApprovalDecisionInput,
  ): Promise<ApprovalDecisionOutcome> {
    const task = await this.tasks.find(input.subject.id);
    if (!task || task.status !== 'in_review') return 'ignored';
    if (input.decision === 'approved') {
      const project = await this.projects.find(task.projectId);
      if (!project) return 'ignored';
      task.status = 'done';
      task.reviewedBy = input.decidedBy;
      task.reviewedAt = input.occurredAt;
      if (input.note !== undefined) {
        task.reviewNote = input.note;
      } else {
        delete task.reviewNote;
      }
      await saveTask(this.tasks, this.resourceClock, task);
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
    return 'applied';
  }
}
