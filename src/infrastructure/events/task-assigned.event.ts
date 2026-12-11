import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import {
  IsOptional,
  IsInt,
  IsString,
  Min,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import type { TaskAssignedPayload } from '../../application/ports/task-completion.ports';

export class TaskAssignedData implements TaskAssignedPayload {
  @IsOptional() @IsString() typeId!: string | null;
  @IsUUID('4') taskId!: string;
  @IsUUID('4') projectId!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) taskTitle!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) projectName!: string;
  @IsUUID('4') assigneeId!: string;
  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID('4')
  previousAssigneeId?: string;
  @IsString() @Matches(/\S/) status!: string;
  @IsInt() @Min(1) entityVersion!: number;
}

@IntegrationEvent({
  type: 'task',
  action: 'assigned',
  version: 1,
  data: TaskAssignedData,
  activity: (d: TaskAssignedData) => ({
    target: { type: 'task', id: d.taskId, label: d.taskTitle },
    scope: { projectId: d.projectId, label: d.projectName },
  }),
})
export class TaskAssignedEvent extends BaseEvent<TaskAssignedData> {}
