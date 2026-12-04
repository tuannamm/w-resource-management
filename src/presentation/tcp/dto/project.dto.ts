import {
  IsDateString,
  IsIn,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  CursorPageQuery,
  IsIsoDate as date,
  OptionalField as optional,
} from '@lib-infrastructure/gateway-rpc/worker';
import { projectListSpec } from '../../../bootstrap/list-specs';
export class ProjectCreateDto {
  @IsString() @Matches(/^[A-Z][A-Z0-9]{1,9}$/) key: string;
  @IsString() @MinLength(1) @MaxLength(100) name: string;
  @IsUUID('4') managerId: string;
  @optional() @IsString() @MaxLength(2000) description?: string;
  @optional() @date() @IsDateString({ strict: true }) startDate?: string;
  @optional() @date() @IsDateString({ strict: true }) endDate?: string;
}
export class ProjectPatchDto {
  @optional() @IsString() @MinLength(1) @MaxLength(100) name?: string;
  @optional() @IsString() @MaxLength(2000) description?: string;
  @optional() @date() @IsDateString({ strict: true }) startDate?: string;
  @optional() @date() @IsDateString({ strict: true }) endDate?: string;
  @optional() @IsInt() @Min(1) version?: number;
}
export class ProjectQueryDto extends CursorPageQuery(projectListSpec) {
  @optional() @IsIn(['active', 'archived']) status?: 'active' | 'archived';
  @optional() @IsString() search?: string;
}
