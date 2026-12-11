import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import {
  IsOptional,
  IsISO8601,
  IsUUID,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import type { TaskCompletedData as CompletionData } from '../../application/ports/task-completion.ports';

export class TaskCompletedData implements CompletionData {
  @IsOptional() @IsString() typeId!: string | null;
  @IsString() @Matches(/\S/) @MaxLength(200) taskTitle!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) projectName!: string;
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
  activity: (d: TaskCompletedData) => ({
    target: { type: 'task', id: d.taskId, label: d.taskTitle },
    scope: { projectId: d.projectId, label: d.projectName },
  }),
})
export class TaskCompletedEvent extends BaseEvent<TaskCompletedData> {}
