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

export class UpdateParticipantsData {
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => ApprovalScopeData)
  scope!: ApprovalScopeData;

  @IsString()
  @Matches(/\S/)
  role!: string;

  @IsInt()
  @Min(1)
  revision!: number;

  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(/\S/, { each: true })
  userIds!: string[];
}

@OutgoingCommand({
  target: 'w-manage-approval',
  pattern: 'approval.update_participants',
  version: 1,
  data: UpdateParticipantsData,
})
export class UpdateParticipantsCommand extends BaseCommand<UpdateParticipantsData> {}
