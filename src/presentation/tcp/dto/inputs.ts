import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  IsNonBlank,
  OptionalField,
  IsUuidV4,
  RequireAtLeastOne,
} from '@lib-infrastructure/gateway-rpc/worker';
import {
  ProjectCreateDto,
  ProjectPatchDto,
  ProjectQueryDto,
} from './project.dto';
import {
  TaskCreateDto,
  TaskPatchDto,
  TaskQueryDto,
  MyTaskQueryDto,
  TaskStatusDto,
  AssigneeDto,
} from './task.dto';
import { RemoveMemberDto, UserDto } from './member.dto';
import {
  CreateTimeEntryDto,
  UpdateTimeEntryDto,
  EntryRangeDto,
  ProjectEntryRangeDto,
  WeekStartDto,
  ListTimesheetsDto,
  ReviewEntryDto,
} from './time-tracking.dto';
export class ListProjectsInput extends ProjectQueryDto {}
export class CreateProjectInput extends ProjectCreateDto {}
export class GetProjectInput {
  @IsUuidV4() projectId: string;
}
@RequireAtLeastOne(
  'name',
  'description',
  'startDate',
  'endDate',
  'typeId',
  'version',
)
export class UpdateProjectInput extends ProjectPatchDto {
  @IsUuidV4() projectId: string;
}
export class ArchiveProjectInput extends GetProjectInput {}
export class RestoreProjectInput extends GetProjectInput {}
export class DeleteProjectInput extends GetProjectInput {}
export class SetProjectManagerInput extends UserDto {
  @IsUuidV4() projectId: string;
}
export class ListTasksInput extends TaskQueryDto {
  @IsUuidV4() projectId: string;
}
export class ListMyTasksInput extends MyTaskQueryDto {}
export class CreateTaskInput extends TaskCreateDto {
  @IsUuidV4() projectId: string;
}
export class GetTaskInput {
  @IsUuidV4() taskId: string;
}
export class BatchTaskCustomFieldsInput {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @IsNonBlank({ each: true })
  taskIds: string[];
}
@RequireAtLeastOne(
  'title',
  'description',
  'priority',
  'dueDate',
  'estimateMinutes',
  'labels',
  'typeId',
  'customFields',
  'version',
)
export class UpdateTaskInput extends TaskPatchDto {
  @IsUuidV4() taskId: string;
}
export class ChangeTaskStatusInput extends TaskStatusDto {
  @IsUuidV4() taskId: string;
}
export class AssignTaskInput extends AssigneeDto {
  @IsUuidV4() taskId: string;
}
export class DeleteTaskInput extends GetTaskInput {}
export class ListMembersInput extends GetProjectInput {}
export class AddMemberInput extends SetProjectManagerInput {}
export class RemoveMemberInput extends RemoveMemberDto {
  @IsUuidV4() projectId: string;
  @IsUuidV4() userId: string;
}
export class CreateTimeEntryInput extends CreateTimeEntryDto {}
@RequireAtLeastOne('taskId', 'workDate', 'durationMinutes', 'note', 'billable')
export class UpdateTimeEntryInput extends UpdateTimeEntryDto {
  @IsUuidV4() entryId: string;
}
export class DeleteTimeEntryInput {
  @IsUuidV4() entryId: string;
}
export class ListMyTimeEntriesInput extends EntryRangeDto {}
export class ListProjectTimeEntriesInput extends ProjectEntryRangeDto {
  @IsUuidV4() projectId: string;
}
export class GetProjectWeekInput extends WeekStartDto {
  @IsUuidV4() projectId: string;
}
export class SubmitTimesheetInput extends WeekStartDto {
  @OptionalField() @IsBoolean() includeApproved?: boolean;
  @IsUuidV4() projectId: string;
}
export class ListProjectTimesheetsInput extends ListTimesheetsDto {
  @IsUuidV4() projectId: string;
}
export class GetTimesheetInput {
  @IsUuidV4() timesheetId: string;
}
export class GetBudgetImpactInput extends GetTimesheetInput {}
export class ReviewAddEntryInput extends ReviewEntryDto {
  @IsUuidV4() timesheetId: string;
}
@RequireAtLeastOne('taskId', 'workDate', 'durationMinutes', 'note', 'billable')
export class ReviewUpdateEntryInput extends UpdateTimeEntryDto {
  @IsUuidV4() timesheetId: string;
  @IsUuidV4() entryId: string;
}
export class ReviewDeleteEntryInput {
  @IsUuidV4() timesheetId: string;
  @IsUuidV4() entryId: string;
}
/**
 * Pre-approval check payload from w-manage-approval. The approval request id
 * travels in the envelope `requestId`, so it is read with `@RequestId()`.
 */
export class ReserveBudgetSubjectDto {
  @IsIn(['timesheet']) type: 'timesheet';
  @IsUuidV4() id: string;
}
export class ReserveBudgetInput {
  @ValidateNested()
  @Type(() => ReserveBudgetSubjectDto)
  subject: ReserveBudgetSubjectDto;
  @IsString() @MaxLength(200) @Matches(/\S/) deciderId: string;
}
