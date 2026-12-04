import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  CursorPageQuery,
  OptionalField as optional,
} from '@lib-infrastructure/gateway-rpc/worker';
import {
  timeEntryListSpec,
  timesheetListSpec,
} from '../../../bootstrap/list-specs';
export class CreateTimeEntryDto {
  @IsUUID('4') projectId: string;
  @optional() @IsUUID('4') taskId?: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  workDate: string;
  @IsInt() @Min(1) @Max(1440) durationMinutes: number;
  @optional() @IsString() @MaxLength(500) note?: string;
  @optional() @IsBoolean() billable?: boolean;
}
export class UpdateTimeEntryDto {
  @optional() @IsUUID('4') projectId?: string;
  @optional() @IsUUID('4') taskId?: string;
  @optional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  workDate?: string;
  @optional() @IsInt() @Min(1) @Max(1440) durationMinutes?: number;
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
  @optional() @IsUUID('4') userId?: string;
}
export class ReviewDto {
  @optional() @IsString() @MaxLength(500) note?: string;
}
export class RejectDto {
  @IsString() @MinLength(1) @MaxLength(500) @Matches(/\S/) note: string;
}
