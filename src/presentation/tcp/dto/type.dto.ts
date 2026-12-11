import {
  IsIn,
  IsInt,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  IsUuidV4,
  OptionalField as optional,
} from '@lib-infrastructure/gateway-rpc/worker';
import {
  TYPE_CODE_PATTERN,
  TYPE_COLORS,
  TYPE_ICONS,
  type TypeColor,
  type TypeIcon,
} from '../../../domain/type/type';

/** Absent and null both mean "no description"; null also clears one. */
const provided = (_object: object, value: unknown) =>
  value !== undefined && value !== null;

export class CreateTypeInput {
  @IsString() @Matches(TYPE_CODE_PATTERN) code: string;
  @IsString() @Matches(/\S/) @MaxLength(50) name: string;
  @ValidateIf(provided) @IsString() @MaxLength(500) description?: string | null;
  @IsIn(TYPE_COLORS) color: TypeColor;
  @IsIn(TYPE_ICONS) icon: TypeIcon;
}
export class UpdateTypeInput {
  @IsUuidV4() id: string;
  @optional() @IsString() @Matches(/\S/) @MaxLength(50) name?: string;
  @ValidateIf(provided) @IsString() @MaxLength(500) description?: string | null;
  @optional() @IsIn(TYPE_COLORS) color?: TypeColor;
  @optional() @IsIn(TYPE_ICONS) icon?: TypeIcon;
  @IsInt() @Min(1) version: number;
}
export class SetTypeActiveInput {
  @IsUuidV4() id: string;
  @IsInt() @Min(1) version: number;
}
