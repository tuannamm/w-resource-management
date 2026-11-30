import {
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
  ReviewDto,
  RejectDto,
} from './time-tracking.dto';
export class ListProjectsInput extends ProjectQueryDto {}
export class CreateProjectInput extends ProjectCreateDto {}
export class GetProjectInput {
  @IsUuidV4() projectId: string;
}
@RequireAtLeastOne('name', 'description', 'startDate', 'endDate', 'version')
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
@RequireAtLeastOne(
  'title',
  'description',
  'priority',
  'dueDate',
  'estimateMinutes',
  'labels',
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
@RequireAtLeastOne(
  'projectId',
  'taskId',
  'workDate',
  'durationMinutes',
  'note',
  'billable',
)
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
export class GetMyTimesheetInput extends WeekStartDto {}
export class SubmitTimesheetInput extends WeekStartDto {}
export class ListTimesheetsInput extends ListTimesheetsDto {}
export class GetTimesheetInput {
  @IsUuidV4() timesheetId: string;
}
export class ApproveTimesheetInput extends ReviewDto {
  @IsUuidV4() timesheetId: string;
}
export class RejectTimesheetInput extends RejectDto {
  @IsUuidV4() timesheetId: string;
}
export class ReopenTimesheetInput extends GetTimesheetInput {}
