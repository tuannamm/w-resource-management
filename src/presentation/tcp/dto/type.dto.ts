import {
  Allow,
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  IsUuidV4,
  OptionalField as optional,
  ToInt,
} from '@lib-infrastructure/gateway-rpc/worker';
import {
  FIELD_KEY_PATTERN,
  FIELD_TYPES,
  MAX_FIELDS_PER_TYPE,
  MAX_OPTIONS_PER_FIELD,
  type FieldConfig,
  type FieldType,
  type FieldValue,
} from '../../../domain/type/custom-fields';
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

/** Field bodies are checked in depth by the domain (config and options depend on the type). */
export class AddFieldInput {
  @IsUuidV4() id: string;
  @IsInt() @Min(1) version: number;
  @IsString() @Matches(FIELD_KEY_PATTERN) key: string;
  @IsString() @Matches(/\S/) @MaxLength(100) label: string;
  @IsIn(FIELD_TYPES) type: FieldType;
  @optional() @IsBoolean() required?: boolean;
  @Allow() defaultValue?: FieldValue | null;
  @ValidateIf(provided) @IsString() @MaxLength(300) helpText?: string | null;
  @optional() @IsBoolean() active?: boolean;
  @optional() @IsObject() config?: FieldConfig;
  @optional()
  @IsArray()
  @ArrayMaxSize(MAX_OPTIONS_PER_FIELD)
  @IsObject({ each: true })
  options?: { value: string; label: string; active?: boolean }[];
}
export class UpdateFieldInput {
  @IsUuidV4() id: string;
  @IsString() @Matches(FIELD_KEY_PATTERN) key: string;
  @IsInt() @Min(1) version: number;
  @optional() @IsString() @Matches(/\S/) @MaxLength(100) label?: string;
  @optional() @IsBoolean() required?: boolean;
  @Allow() defaultValue?: FieldValue | null;
  @ValidateIf(provided) @IsString() @MaxLength(300) helpText?: string | null;
  @optional() @IsBoolean() active?: boolean;
  @optional() @IsObject() config?: FieldConfig;
  @optional()
  @IsArray()
  @ArrayMaxSize(MAX_OPTIONS_PER_FIELD)
  @IsObject({ each: true })
  options?: { value: string; label: string; active?: boolean }[];
  @optional() @IsInt() @Min(0) @Max(MAX_FIELDS_PER_TYPE - 1) order?: number;
}
export class ReorderFieldsInput {
  @IsUuidV4() id: string;
  @IsInt() @Min(1) version: number;
  @IsArray()
  @ArrayMaxSize(MAX_FIELDS_PER_TYPE)
  @IsString({ each: true })
  keys: string[];
}
export class GetSchemaInput {
  @IsUuidV4() id: string;
  @ToInt() @IsInt() @Min(1) version: number;
}
