import {
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateBy,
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
  @IsUUID('4') typeId: string;
  @optional() @IsString() @MaxLength(2000) description?: string;
  @optional() @date() @IsDateString({ strict: true }) startDate?: string;
  @optional() @date() @IsDateString({ strict: true }) endDate?: string;
  @optional()
  @IsNumber()
  @Min(0.25)
  @Max(1_000_000)
  @ValidateBy({
    name: 'isQuarterHour',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'number' &&
        Number.isFinite(value) &&
        Number.isInteger(value * 4),
      defaultMessage: () => 'budgetHours must be a multiple of 0.25',
    },
  })
  budgetHours?: number;
}
export class ProjectPatchDto {
  @optional() @IsUUID('4') typeId?: string;
  @optional() @IsString() @MinLength(1) @MaxLength(100) name?: string;
  @optional() @IsString() @MaxLength(2000) description?: string;
  @optional() @date() @IsDateString({ strict: true }) startDate?: string;
  @optional() @date() @IsDateString({ strict: true }) endDate?: string;
  @optional() @IsInt() @Min(1) version?: number;
}
export class ProjectQueryDto extends CursorPageQuery(projectListSpec) {
  @optional() @IsIn(['active', 'submitted', 'completed', 'archived']) status?:
    'active' | 'submitted' | 'completed' | 'archived';
  @optional() @IsUUID('4') typeId?: string;
  @optional() @IsString() search?: string;
}
