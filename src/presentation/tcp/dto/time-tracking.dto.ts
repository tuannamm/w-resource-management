import {
  IsBoolean,
  IsDateString,
  IsDivisibleBy,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  CursorPageQuery,
  OptionalField as optional,
} from '@lib-infrastructure/gateway-rpc/worker';
import {
  timeEntryListSpec,
  timesheetListSpec,
} from '../../../bootstrap/list-specs';
const QUARTER = 15;
export class CreateTimeEntryDto {
  @IsUUID('4') projectId: string;
  @IsUUID('4') taskId: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  workDate: string;
  @IsInt() @Min(QUARTER) @Max(1440) @IsDivisibleBy(QUARTER)
  durationMinutes: number;
  @optional() @IsString() @MaxLength(500) note?: string;
  @optional() @IsBoolean() billable?: boolean;
}
export class UpdateTimeEntryDto {
  @optional() @IsUUID('4') taskId?: string;
  @optional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  workDate?: string;
  @optional() @IsInt() @Min(QUARTER) @Max(1440) @IsDivisibleBy(QUARTER)
  durationMinutes?: number;
  @optional() @IsString() @MaxLength(500) note?: string;
  @optional() @IsBoolean() billable?: boolean;
}
/** SM entry added while reviewing: the project comes from the timesheet. */
export class ReviewEntryDto {
  @IsUUID('4') taskId: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  workDate: string;
  @IsInt() @Min(QUARTER) @Max(1440) @IsDivisibleBy(QUARTER)
  durationMinutes: number;
  @optional() @IsString() @MaxLength(500) note?: string;
  @optional() @IsBoolean() billable?: boolean;
}
export class EntryRangeDto extends CursorPageQuery(timeEntryListSpec) {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) from: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) to: string;
}
export class ProjectEntryRangeDto extends EntryRangeDto {
  @optional() @IsUUID('4') userId?: string;
}
export class WeekStartDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  weekStart: string;
}
export class ListTimesheetsDto extends CursorPageQuery(timesheetListSpec) {
  @optional() @IsIn(['draft', 'submitted', 'approved', 'rejected']) status?:
    'draft' | 'submitted' | 'approved' | 'rejected';
  @optional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  weekStart?: string;
}
