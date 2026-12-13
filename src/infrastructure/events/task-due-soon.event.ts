import { RequestContext } from '@lib-infrastructure/core';
import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import {
  IsDateString,
  IsInt,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { TaskDueSoonPayload } from '../../application/ports/due-reminder.ports';

export class TaskDueSoonData implements TaskDueSoonPayload {
  @IsString() @Matches(/\S/) taskId!: string;
  @IsString() @Matches(/\S/) taskKey!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) title!: string;
  @IsString() @Matches(/\S/) projectId!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) projectName!: string;
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  dueDate!: string;
  @IsInt() @Min(1) daysLeft!: number;
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @Matches(/\S/)
  assigneeId!: string | null;
  @ValidateIf((_object, value) => value !== null)
  @IsString()
  @Matches(/\S/)
  managerId!: string | null;
}

@IntegrationEvent({
  type: 'task',
  action: 'due_soon',
  version: 1,
  data: TaskDueSoonData,
})
export class TaskDueSoonEvent extends BaseEvent<TaskDueSoonData> {}

export function taskDueSoonEvent(data: TaskDueSoonData): TaskDueSoonEvent {
  const current = RequestContext.current();
  const systemActor =
    current?.actor?.type === 'system' && current.actor.id.trim().length > 0
      ? current.actor
      : {
          type: 'system' as const,
          id: process.env.SERVICE_NAME?.trim() || 'w-resource-management',
        };
  return RequestContext.run(
    {
      ...current,
      actor: systemActor,
    },
    () => new TaskDueSoonEvent(data),
  );
}
