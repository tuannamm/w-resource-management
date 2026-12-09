import { BaseCommand, OutgoingCommand } from '@lib-infrastructure/events';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsDefined,
  IsObject,
  IsInt,
  Min,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';
import { ApprovalScopeData } from './create-approval-request.command';

export class ReassignApproversData {
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalScopeData)
  scope!: ApprovalScopeData;

  @IsInt()
  @Min(1)
  scopeRevision!: number;

  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(/\S/, { each: true })
  approvers!: string[];
}

@OutgoingCommand({
  target: 'w-manage-approval',
  pattern: 'approval.reassign_approvers',
  version: 1,
  data: ReassignApproversData,
})
export class ReassignApproversCommand extends BaseCommand<ReassignApproversData> {}
