import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  CursorPageQuery,
  IsIsoDate as date,
  OptionalField as optional,
} from '@lib-infrastructure/gateway-rpc/worker';
import { taskListSpec } from '../../../bootstrap/list-specs';
import { priorities, statuses } from './constants';
export class TaskCreateDto {
  @IsUUID('4') typeId: string;
  /** Version of the type's fields the client rendered; a newer one is SCHEMA_VERSION_CONFLICT. */
  @optional() @IsInt() @Min(1) schemaVersion?: number;
  @optional() @IsObject() customFields?: Record<string, unknown>;
  @IsString() @MinLength(1) @MaxLength(200) title: string;
  @optional() @IsString() @MaxLength(2000) description?: string;
  @optional() @IsIn(priorities) priority?: (typeof priorities)[number];
  @optional() @IsUUID('4') assigneeId?: string;
  @optional() @date() @IsDateString({ strict: true }) dueDate?: string;
  @optional() @IsInt() @Min(1) @Max(100000) estimateMinutes?: number;
  @optional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(30, { each: true })
  labels?: string[];
}
export class TaskPatchDto {
  /** Only the task's own type is accepted; anything else is TYPE_IMMUTABLE. */
  @optional() @IsUUID('4') typeId?: string;
  @optional() @IsInt() @Min(1) schemaVersion?: number;
  /** A value sets a key, null clears it; other keys stay. */
  @optional() @IsObject() customFields?: Record<string, unknown>;
  @optional() @IsString() @MinLength(1) @MaxLength(200) title?: string;
  @optional() @IsString() @MaxLength(2000) description?: string;
  @optional() @IsIn(priorities) priority?: (typeof priorities)[number];
  @optional() @date() @IsDateString({ strict: true }) dueDate?: string;
  @optional() @IsInt() @Min(1) @Max(100000) estimateMinutes?: number;
  @optional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(30, { each: true })
  labels?: string[];
  @optional() @IsInt() @Min(1) version?: number;
}
export class TaskStatusDto {
  @IsIn(statuses) status: (typeof statuses)[number];
  @optional() @IsInt() @Min(1) version?: number;
}
export class AssigneeDto {
  @ValidateIf((_object, value) => value !== null) @IsUUID('4') assigneeId:
    string | null;
}
export class TaskQueryDto extends CursorPageQuery(taskListSpec) {
  @optional() @IsIn(statuses) status?: (typeof statuses)[number];
  @optional() @IsUUID('4') assigneeId?: string;
  @optional() @IsIn(priorities) priority?: (typeof priorities)[number];
  @optional() @IsUUID('4') typeId?: string;
  @optional() @IsString() search?: string;
}
export class MyTaskQueryDto extends CursorPageQuery(taskListSpec) {
  @optional() @IsUUID('4') typeId?: string;
  @optional() @IsIn(statuses) status?: (typeof statuses)[number];
}
