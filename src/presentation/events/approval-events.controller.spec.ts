import 'reflect-metadata';
import {
  PATTERN_HANDLER_METADATA,
  PATTERN_METADATA,
} from '@nestjs/microservices/constants';
import { PatternHandler } from '@nestjs/microservices/enums/pattern-handler.enum';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { ConsumedEnvelope } from '@lib-infrastructure/events';
import type { ApplyApprovalDecisionHandler } from '../../application/commands/apply-approval-decision.handler';
import {
  ApprovalEventsController,
  ApprovalRequestApprovedData,
  ApprovalRequestRejectedData,
} from './approval-events.controller';

describe('ApprovalEventsController', () => {
  it('binds @ConsumedEvent patterns for approval_request.approved and approval_request.rejected', () => {
    const prototype = ApprovalEventsController.prototype;
    expect(
      Reflect.getMetadata(PATTERN_HANDLER_METADATA, prototype.onApproved),
    ).toBe(PatternHandler.EVENT);
    expect(Reflect.getMetadata(PATTERN_METADATA, prototype.onApproved)).toEqual(
      ['approval_request.approved'],
    );
    expect(
      Reflect.getMetadata(PATTERN_HANDLER_METADATA, prototype.onRejected),
    ).toBe(PatternHandler.EVENT);
    expect(Reflect.getMetadata(PATTERN_METADATA, prototype.onRejected)).toEqual(
      ['approval_request.rejected'],
    );
  });

  it('validates consumer-owned approved/rejected data classes and strips extra publisher fields', () => {
    const approved = plainToInstance(ApprovalRequestApprovedData, {
      requestId: 'req-1',
      subject: { type: 'task', id: 'task-1', label: 'Extra label ignored' },
      scope: { projectId: 'proj-1', label: 'Extra scope ignored' },
      requestedBy: { type: 'user', id: 'u-1' },
      decidedBy: 'pm-1',
      note: 'Approved',
      auto: true,
    });
    expect(
      validateSync(approved, {
        whitelist: true,
        forbidNonWhitelisted: false,
      }),
    ).toHaveLength(0);
    expect(approved).not.toHaveProperty('scope');
    expect(approved).not.toHaveProperty('requestedBy');
    expect(approved.subject).not.toHaveProperty('label');

    const rejected = plainToInstance(ApprovalRequestRejectedData, {
      requestId: 'req-2',
      subject: { type: 'timesheet', id: 'ts-1', label: 'Ignored' },
      decidedBy: 'senior-1',
      note: 'Fix hours',
    });
    expect(
      validateSync(rejected, {
        whitelist: true,
        forbidNonWhitelisted: false,
      }),
    ).toHaveLength(0);

    const invalid = plainToInstance(ApprovalRequestApprovedData, {
      requestId: '',
      subject: { type: 'task', id: '' },
      decidedBy: ' ',
    });
    expect(
      validateSync(invalid, {
        whitelist: true,
        forbidNonWhitelisted: false,
      }).length,
    ).toBeGreaterThan(0);
  });

  it('forwards approved and rejected envelopes to ApplyApprovalDecisionHandler', async () => {
    const execute = jest.fn(async () => 'applied' as const);
    const controller = new ApprovalEventsController({
      execute,
    } as unknown as ApplyApprovalDecisionHandler);

    await controller.onApproved({
      id: 'ev-1',
      type: 'approval_request',
      action: 'approved',
      version: 1,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T10:00:00.000Z',
      correlationId: 'corr-1',
      actor: { type: 'user', id: 'pm-1' },
      data: {
        requestId: 'req-1',
        subject: { type: 'task', id: 'task-1' },
        decidedBy: 'pm-1',
        note: 'Great',
        auto: false,
      },
    } as ConsumedEnvelope<ApprovalRequestApprovedData>);

    await controller.onRejected({
      id: 'ev-2',
      type: 'approval_request',
      action: 'rejected',
      version: 1,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T10:05:00.000Z',
      correlationId: 'corr-2',
      actor: { type: 'user', id: 'senior-1' },
      data: {
        requestId: 'req-2',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'senior-1',
        note: 'Missing entry',
      },
    } as ConsumedEnvelope<ApprovalRequestRejectedData>);

    expect(execute).toHaveBeenNthCalledWith(1, {
      decision: 'approved',
      requestId: 'req-1',
      subject: { type: 'task', id: 'task-1' },
      decidedBy: 'pm-1',
      occurredAt: '2026-12-08T10:00:00.000Z',
      note: 'Great',
      auto: false,
    });
    expect(execute).toHaveBeenNthCalledWith(2, {
      decision: 'rejected',
      requestId: 'req-2',
      subject: { type: 'timesheet', id: 'ts-1' },
      decidedBy: 'senior-1',
      occurredAt: '2026-12-08T10:05:00.000Z',
      note: 'Missing entry',
    });
  });
});
