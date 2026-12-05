import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { IsISO8601, IsUUID } from 'class-validator';
import type { TaskCompletedData as CompletionData } from '../../application/ports/task-completion.ports';

export class TaskCompletedData implements CompletionData {
  @IsUUID('4') taskId!: string;
  @IsUUID('4') projectId!: string;
  @IsUUID('4') completedBy!: string;
  @IsISO8601({ strict: true }) completedAt!: string;
}

@IntegrationEvent({
  type: 'task',
  action: 'completed',
  version: 1,
  data: TaskCompletedData,
})
export class TaskCompletedEvent extends BaseEvent<TaskCompletedData> {}
