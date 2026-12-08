import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import type { TaskReviewRequestedPayload } from '../../application/ports/task-completion.ports';

export class TaskReviewRequestedData implements TaskReviewRequestedPayload {
  @IsUUID('4') taskId!: string;
  @IsUUID('4') projectId!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) taskTitle!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) projectName!: string;
  @IsUUID('4') managerId!: string;
}

@IntegrationEvent({
  type: 'task',
  action: 'review_requested',
  version: 1,
  data: TaskReviewRequestedData,
  approval: (d: TaskReviewRequestedData) => ({
    intent: 'request',
    subject: { type: 'task', id: d.taskId, label: d.taskTitle },
    scope: { projectId: d.projectId, label: d.projectName },
    approvers: [d.managerId],
  }),
  activity: (d: TaskReviewRequestedData) => ({
    target: { type: 'task', id: d.taskId, label: d.taskTitle },
    scope: { projectId: d.projectId, label: d.projectName },
  }),
})
export class TaskReviewRequestedEvent extends BaseEvent<TaskReviewRequestedData> {}
