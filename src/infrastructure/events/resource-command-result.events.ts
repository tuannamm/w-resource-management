import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';

export class ResourceCommandError {
  @IsString() code!: string;
  @IsString() message!: string;
}
export class ResourceCommandResultData {
  @IsBoolean() ok!: boolean;
  @IsOptional() @IsBoolean() alreadyDone?: boolean;
  @IsOptional()
  @ValidateNested()
  @Type(() => ResourceCommandError)
  error?: ResourceCommandError;
}
export class ChangeProjectManagerResultData extends ResourceCommandResultData {
  @IsUUID('4') projectId!: string;
  @IsOptional() @IsUUID('4') previousManagerId?: string;
}
export class TaskAssignmentData {
  @IsUUID('4') taskId!: string;
  @IsUUID('4') previousAssigneeId!: string;
  @IsUUID('4') newAssigneeId!: string;
}
export class TaskAssignmentSkipData {
  @IsUUID('4') taskId!: string;
  @IsString() reason!: string;
}
export class RestoreTaskAssigneesResultData extends ResourceCommandResultData {
  @IsOptional() @IsArray() @IsUUID('4', { each: true }) restored?: string[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TaskAssignmentSkipData)
  skipped?: TaskAssignmentSkipData[];
}
export class ReassignUserTasksResultData extends ResourceCommandResultData {
  @IsUUID('4') userId!: string;
  @IsOptional() @IsInt() @Min(0) reassignedCount?: number;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TaskAssignmentData)
  assignments?: TaskAssignmentData[];
}
@IntegrationEvent({
  type: 'resource',
  action: 'change_project_manager_result',
  version: 1,
  data: ChangeProjectManagerResultData,
  activity: (data) => ({
    target: { type: 'project', id: data.projectId, label: data.projectId },
  }),
})
export class ChangeProjectManagerResultEvent extends BaseEvent<ChangeProjectManagerResultData> {}

@IntegrationEvent({
  type: 'resource',
  action: 'reassign_user_tasks_to_managers_result',
  version: 1,
  data: ReassignUserTasksResultData,
  activity: (data) => ({
    target: { type: 'user', id: data.userId, label: data.userId },
  }),
})
export class ReassignUserTasksResultEvent extends BaseEvent<ReassignUserTasksResultData> {}

@IntegrationEvent({
  type: 'resource', action: 'restore_task_assignees_result', version: 1,
  data: RestoreTaskAssigneesResultData,
  activity: (data) => ({ target: { type: 'task', id: data.restored?.[0] ?? data.skipped?.[0]?.taskId ?? 'task-assignments', label: 'Task assignments' } }),
})
export class RestoreTaskAssigneesResultEvent extends BaseEvent<RestoreTaskAssigneesResultData> {}
