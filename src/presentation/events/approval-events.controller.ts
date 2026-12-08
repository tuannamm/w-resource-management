import { Controller } from '@nestjs/common';
import { Payload } from '@nestjs/microservices';
import {
  ConsumedEvent,
  type ConsumedEnvelope,
} from '@lib-infrastructure/events';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsDefined,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { ApplyApprovalDecisionHandler } from '../../application/commands/apply-approval-decision.handler';

export const MAX_APPROVAL_NOTE_LENGTH = 1000;

export class ApprovalDecisionSubjectData {
  @IsString()
  @Matches(/\S/)
  type!: string;

  @IsString()
  @Matches(/\S/)
  id!: string;
}

export class ApprovalRequestApprovedData {
  @IsString()
  @Matches(/\S/)
  requestId!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => ApprovalDecisionSubjectData)
  subject!: ApprovalDecisionSubjectData;

  @IsString()
  @Matches(/\S/)
  decidedBy!: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_APPROVAL_NOTE_LENGTH)
  note?: string;

  @IsOptional()
  @IsBoolean()
  auto?: boolean;
}

export class ApprovalRequestRejectedData {
  @IsString()
  @Matches(/\S/)
  requestId!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => ApprovalDecisionSubjectData)
  subject!: ApprovalDecisionSubjectData;

  @IsString()
  @Matches(/\S/)
  decidedBy!: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_APPROVAL_NOTE_LENGTH)
  note?: string;
}

@Controller()
export class ApprovalEventsController {
  constructor(private readonly decisions: ApplyApprovalDecisionHandler) {}

  @ConsumedEvent({
    type: 'approval_request',
    action: 'approved',
    version: 1,
    data: ApprovalRequestApprovedData,
  })
  async onApproved(
    @Payload() event: ConsumedEnvelope<ApprovalRequestApprovedData>,
  ): Promise<void> {
    await this.decisions.execute({
      decision: 'approved',
      requestId: event.data.requestId,
      subject: event.data.subject,
      decidedBy: event.data.decidedBy,
      occurredAt: event.occurredAt,
      note: event.data.note,
      auto: event.data.auto,
    });
  }

  @ConsumedEvent({
    type: 'approval_request',
    action: 'rejected',
    version: 1,
    data: ApprovalRequestRejectedData,
  })
  async onRejected(
    @Payload() event: ConsumedEnvelope<ApprovalRequestRejectedData>,
  ): Promise<void> {
    await this.decisions.execute({
      decision: 'rejected',
      requestId: event.data.requestId,
      subject: event.data.subject,
      decidedBy: event.data.decidedBy,
      occurredAt: event.occurredAt,
      note: event.data.note,
    });
  }
}
