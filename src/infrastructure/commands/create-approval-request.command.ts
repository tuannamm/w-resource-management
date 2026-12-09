import { BaseCommand, OutgoingCommand } from '@lib-infrastructure/events';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDefined,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class ApprovalSubjectData {
  @IsString() @Matches(/\S/) type!: string;
  @IsString() @Matches(/\S/) id!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) label!: string;
}

export class ApprovalScopeData {
  @IsString() @Matches(/\S/) projectId!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) label!: string;
}

export class CreateApprovalRequestData {
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalSubjectData)
  subject!: ApprovalSubjectData;

  @ValidateIf((_object, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalScopeData)
  scope?: ApprovalScopeData;

  @ValidateBy({
    name: 'scopeRevisionMatchesScope',
    validator: {
      validate: (value, args) =>
        (args?.object as { scope?: unknown } | undefined)?.scope === undefined
          ? value === undefined
          : Number.isInteger(value) && value >= 1,
    },
  })
  scopeRevision?: number;

  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(/\S/, { each: true })
  approvers!: string[];
}

@OutgoingCommand({
  target: 'w-manage-approval',
  pattern: 'approval.create_request',
  version: 1,
  data: CreateApprovalRequestData,
})
export class CreateApprovalRequestCommand extends BaseCommand<CreateApprovalRequestData> {}
