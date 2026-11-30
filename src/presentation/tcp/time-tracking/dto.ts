import { Type, type ClassConstructor } from 'class-transformer';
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
import { ApplicationError } from '../../../application/errors/application-error';
import { optional, parse } from '../dto/validation';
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
export class EntryRangeDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) from: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsDateString({ strict: true }) to: string;
}
export class ProjectEntryRangeDto extends EntryRangeDto {
  @optional() @IsUUID('4') userId?: string;
}
export class EntryIdDto {
  @IsUUID('4') entryId: string;
}
export class ProjectIdDto {
  @IsUUID('4') projectId: string;
}
export class TimesheetIdDto {
  @IsUUID('4') timesheetId: string;
}
export class WeekStartDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  weekStart: string;
}
export class ListTimesheetsDto {
  @optional() @IsIn(['draft', 'submitted', 'approved', 'rejected']) status?:
    'draft' | 'submitted' | 'approved' | 'rejected';
  @optional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  weekStart?: string;
  @optional() @IsUUID('4') userId?: string;
  @Type(() => Number) @IsInt() @Min(1) page = 1;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 10;
}
export class ReviewDto {
  @optional() @IsString() @MaxLength(500) note?: string;
}
export class RejectDto {
  @IsString() @MinLength(1) @MaxLength(500) @Matches(/\S/) note: string;
}
// Ops without a body (submit, reopen). A class-validator DTO cannot model "nothing":
// with forbidUnknownValues an undecorated class rejects even `{}`. So check by hand:
// a missing/null/empty body is fine, any field is an error.
export function expectNoBody(value: unknown): void {
  if (value === undefined || value === null) return;
  const fields =
    typeof value === 'object' && !Array.isArray(value)
      ? Object.keys(value)
      : ['$'];
  if (fields.length > 0)
    throw new ApplicationError('VALIDATION_ERROR', 'Invalid fields', {
      fields,
    });
}
export async function dto<T extends object>(
  type: ClassConstructor<T>,
  value: unknown,
): Promise<T> {
  return parse(type, value, {
    objectField: '$',
    error: (_message, fields) =>
      new ApplicationError('VALIDATION_ERROR', 'Invalid fields', { fields }),
  });
}
