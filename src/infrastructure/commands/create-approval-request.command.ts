import { BaseCommand, OutgoingCommand } from '@lib-infrastructure/events';
import { Type } from 'class-transformer';
import {
  IsDefined,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  ValidateBy,
  ValidateNested,
} from 'class-validator';

export class ApprovalSubjectData {
  @IsString() @Matches(/\S/) type!: string;
  @IsString() @Matches(/\S/) id!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) label!: string;
}

export class ApprovalScopeData extends ApprovalSubjectData {}

export class CreateApprovalRequestData {
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalSubjectData)
  subject!: ApprovalSubjectData;

  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalScopeData)
  scope!: ApprovalScopeData;

  @IsDefined()
  @IsObject()
  @ValidateBy({
    name: 'participants',
    validator: {
      validate: (value) =>
        value !== null &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.entries(value).every(
          ([role, ids]) =>
            /\S/.test(role) &&
            Array.isArray(ids) &&
            ids.length <= 50 &&
            new Set(ids).size === ids.length &&
            ids.every((id: unknown) => typeof id === 'string' && /\S/.test(id)),
        ),
    },
  })
  participants!: Record<string, string[]>;
}

@OutgoingCommand({
  target: 'w-manage-approval',
  pattern: 'approval.create_request',
  version: 2,
  data: CreateApprovalRequestData,
})
export class CreateApprovalRequestCommand extends BaseCommand<CreateApprovalRequestData> {}
