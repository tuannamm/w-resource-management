import { Controller, Inject, Optional } from '@nestjs/common';
import { Payload } from '@nestjs/microservices';
import {
  ConsumedEvent,
  type ConsumedEnvelope,
} from '@lib-infrastructure/events';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsISO8601,
  IsDefined,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { ApplyApprovalDecisionHandler } from '../../application/commands/apply-approval-decision.handler';
import {
  noopListViewProjector,
  type ListViewProjector,
} from '../../application/ports/list-views.ports';
import { TimeTrackingRepository } from '../../application/time-tracking/ports';
import { LIST_VIEW_PROJECTOR } from '../../bootstrap/tokens';
import { ProjectSettlementHandler } from '../../application/project-review/project-settlement.handler';

export const MAX_APPROVAL_NOTE_LENGTH = 1000;

export class ApprovalDecisionSubjectData {
  @IsString()
  @Matches(/\S/)
  type!: string;

  @IsString()
  @Matches(/\S/)
  id!: string;
}

export class ApprovalRequestCreatedData {
  @IsString()
  @Matches(/\S/)
  requestId!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => ApprovalDecisionSubjectData)
  subject!: ApprovalDecisionSubjectData;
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

  @IsISO8601()
  decidedAt!: string;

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

  @IsISO8601()
  decidedAt!: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(MAX_APPROVAL_NOTE_LENGTH)
  note!: string;
}

export class ApprovalRequestChangesRequestedData extends ApprovalRequestRejectedData {}

export class ApprovalRequestWithdrawnData extends ApprovalRequestCreatedData {
  @IsString()
  @Matches(/\S/)
  withdrawnBy!: string;

  @IsISO8601()
  withdrawnAt!: string;
}

@Controller()
export class ApprovalEventsController {
  constructor(
    private readonly decisions: ApplyApprovalDecisionHandler,
    @Inject(LIST_VIEW_PROJECTOR)
    private readonly listViews: ListViewProjector = noopListViewProjector,
    @Optional()
    @Inject(TimeTrackingRepository)
    private readonly timeTracking?: TimeTrackingRepository,
    @Optional() private readonly projectSettlement?: ProjectSettlementHandler,
  ) {}

  @ConsumedEvent({
    type: 'approval_request',
    action: 'created',
    version: 2,
    data: ApprovalRequestCreatedData,
  })
  async onCreated(
    @Payload() event: ConsumedEnvelope<ApprovalRequestCreatedData>,
  ): Promise<void> {
    await this.listViews.onApprovalRequestCreated({
      requestId: event.data.requestId,
      subjectType: event.data.subject.type,
      subjectId: event.data.subject.id,
    });
    if (event.data.subject.type === 'timesheet' && this.timeTracking) {
      await this.timeTracking.attachApprovalRequest(
        event.data.subject.id,
        event.data.requestId,
      );
    }
    if (event.data.subject.type === 'project' && this.projectSettlement)
      await this.projectSettlement.created(
        event.data.subject.id,
        event.data.requestId,
      );
  }

  @ConsumedEvent({
    type: 'approval_request',
    action: 'approved',
    version: 2,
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
      occurredAt: event.data.decidedAt,
      note: event.data.note,
      auto: event.data.auto,
    });
  }

  @ConsumedEvent({
    type: 'approval_request',
    action: 'rejected',
    version: 2,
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
      occurredAt: event.data.decidedAt,
      note: event.data.note,
    });
  }
  @ConsumedEvent({
    type: 'approval_request',
    action: 'changes_requested',
    version: 1,
    data: ApprovalRequestChangesRequestedData,
  })
  async onChangesRequested(
    @Payload() event: ConsumedEnvelope<ApprovalRequestChangesRequestedData>,
  ): Promise<void> {
    await this.decisions.execute({
      decision: 'changes_requested',
      requestId: event.data.requestId,
      subject: event.data.subject,
      decidedBy: event.data.decidedBy,
      occurredAt: event.data.decidedAt,
      note: event.data.note,
    });
  }

  @ConsumedEvent({
    type: 'approval_request',
    action: 'withdrawn',
    version: 1,
    data: ApprovalRequestWithdrawnData,
  })
  async onWithdrawn(
    @Payload() event: ConsumedEnvelope<ApprovalRequestWithdrawnData>,
  ): Promise<void> {
    await this.decisions.execute({
      decision: 'withdrawn',
      requestId: event.data.requestId,
      subject: event.data.subject,
      decidedBy: event.data.withdrawnBy,
      occurredAt: event.data.withdrawnAt,
    });
  }
}
