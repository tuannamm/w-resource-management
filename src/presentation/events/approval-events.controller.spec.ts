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
import type { ListViewProjector } from '../../application/ports/list-views.ports';
import type { TimeTrackingRepository } from '../../application/time-tracking/ports';
import {
  ApprovalEventsController,
  ApprovalRequestApprovedData,
  ApprovalRequestCreatedData,
  ApprovalRequestRejectedData,
  ApprovalRequestChangesRequestedData,
  ApprovalRequestWithdrawnData,
} from './approval-events.controller';

describe('ApprovalEventsController', () => {
  it('binds @ConsumedEvent patterns for approval_request.created, approved, and rejected', () => {
    const prototype = ApprovalEventsController.prototype;
    expect(
      Reflect.getMetadata(PATTERN_HANDLER_METADATA, prototype.onCreated),
    ).toBe(PatternHandler.EVENT);
    expect(Reflect.getMetadata(PATTERN_METADATA, prototype.onCreated)).toEqual([
      'approval_request.created',
    ]);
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

  it('validates consumer-owned created/approved/rejected data classes and strips extra publisher fields', () => {
    const created = plainToInstance(ApprovalRequestCreatedData, {
      requestId: 'req-0',
      subject: { type: 'task', id: 'task-1', label: 'Extra label ignored' },
      scope: { projectId: 'proj-1', label: 'Ignored' },
      requestedBy: { type: 'user', id: 'u-1' },
      approvers: ['pm-1', 'pm-2'],
    });
    expect(
      validateSync(created, {
        whitelist: true,
        forbidNonWhitelisted: false,
      }),
    ).toHaveLength(0);
    expect(created).not.toHaveProperty('scope');
    expect(created).not.toHaveProperty('requestedBy');
    expect(created).not.toHaveProperty('approvers');
    expect(created.subject).not.toHaveProperty('label');
    const approved = plainToInstance(ApprovalRequestApprovedData, {
      requestId: 'req-1',
      subject: { type: 'task', id: 'task-1', label: 'Extra label ignored' },
      scope: { projectId: 'proj-1', label: 'Extra scope ignored' },
      requestedBy: { type: 'user', id: 'u-1' },
      decidedBy: 'pm-1',
      decidedAt: '2026-12-08T10:00:00.000Z',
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
      decidedAt: '2026-12-08T10:00:00.000Z',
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
      decidedAt: '2026-12-08T10:00:00.000Z',
    });
    expect(
      validateSync(invalid, {
        whitelist: true,
        forbidNonWhitelisted: false,
      }).length,
    ).toBeGreaterThan(0);
  });

  it('forwards created to projector and approved/rejected envelopes to ApplyApprovalDecisionHandler', async () => {
    const execute = jest.fn(async () => 'applied' as const);
    const onApprovalRequestCreated = jest.fn(async () => undefined);
    const attachApprovalRequest = jest.fn(async () => true);
    const controller = new ApprovalEventsController(
      { execute } as unknown as ApplyApprovalDecisionHandler,
      { onApprovalRequestCreated } as unknown as ListViewProjector,
      { attachApprovalRequest } as unknown as TimeTrackingRepository,
    );

    await controller.onCreated({
      id: 'ev-0',
      type: 'approval_request',
      action: 'created',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T09:55:00.000Z',
      correlationId: 'corr-0',
      actor: { type: 'user', id: 'u-1' },
      data: {
        requestId: 'req-0',
        subject: { type: 'task', id: 'task-1' },
      },
    } as ConsumedEnvelope<ApprovalRequestCreatedData>);

    expect(onApprovalRequestCreated).toHaveBeenCalledWith({
      requestId: 'req-0',
      subjectType: 'task',
      subjectId: 'task-1',
    });
    expect(attachApprovalRequest).not.toHaveBeenCalled();

    await controller.onCreated({
      id: 'ev-0-ts',
      type: 'approval_request',
      action: 'created',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T09:56:00.000Z',
      correlationId: 'corr-0-ts',
      actor: { type: 'user', id: 'pm-1' },
      data: {
        requestId: 'req-ts-0',
        subject: { type: 'timesheet', id: 'ts-1' },
      },
    } as ConsumedEnvelope<ApprovalRequestCreatedData>);

    expect(attachApprovalRequest).toHaveBeenCalledWith('ts-1', 'req-ts-0');

    await controller.onApproved({
      id: 'ev-1',
      type: 'approval_request',
      action: 'approved',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T10:00:00.000Z',
      correlationId: 'corr-1',
      actor: { type: 'user', id: 'pm-1' },
      data: {
        requestId: 'req-1',
        subject: { type: 'task', id: 'task-1' },
        decidedBy: 'pm-1',
        decidedAt: '2026-12-08T10:00:00.000Z',
        note: 'Great',
        auto: false,
      },
    } as ConsumedEnvelope<ApprovalRequestApprovedData>);

    await controller.onRejected({
      id: 'ev-2',
      type: 'approval_request',
      action: 'rejected',
      version: 2,
      source: 'w-manage-approval',
      occurredAt: '2026-12-08T10:05:00.000Z',
      correlationId: 'corr-2',
      actor: { type: 'user', id: 'senior-1' },
      data: {
        requestId: 'req-2',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'senior-1',
        decidedAt: '2026-12-08T10:05:00.000Z',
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

it.each(['changes_requested', 'withdrawn'] as const)(
  'routes %s with its payload timestamp',
  async (action) => {
    const execute = jest.fn(async () => 'applied' as const);
    const controller = new ApprovalEventsController({
      execute,
    } as unknown as ApplyApprovalDecisionHandler);
    const at = '2026-12-08T10:00:00.000Z';
    const common = { requestId: 'r', subject: { type: 'task', id: 't' } };
    if (action === 'changes_requested') {
      const data = plainToInstance(ApprovalRequestChangesRequestedData, {
        ...common,
        decidedBy: 'reviewer',
        decidedAt: at,
        note: 'Edit',
      });
      expect(validateSync(data)).toHaveLength(0);
      await controller.onChangesRequested({
        data,
      } as ConsumedEnvelope<ApprovalRequestChangesRequestedData>);
    } else {
      const data = plainToInstance(ApprovalRequestWithdrawnData, {
        ...common,
        withdrawnBy: 'requester',
        withdrawnAt: at,
      });
      expect(validateSync(data)).toHaveLength(0);
      await controller.onWithdrawn({
        data,
      } as ConsumedEnvelope<ApprovalRequestWithdrawnData>);
    }
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: action,
        requestId: 'r',
        occurredAt: at,
      }),
    );
  },
);

it('rejects blank changes notes and invalid withdrawal timestamps', () => {
  expect(
    validateSync(
      plainToInstance(ApprovalRequestChangesRequestedData, {
        requestId: 'r',
        subject: { type: 'task', id: 't' },
        decidedBy: 'u',
        decidedAt: '2026-12-08T10:00:00.000Z',
        note: ' ',
      }),
    ).map((error) => error.property),
  ).toContain('note');
  expect(
    validateSync(
      plainToInstance(ApprovalRequestWithdrawnData, {
        requestId: 'r',
        subject: { type: 'task', id: 't' },
        withdrawnBy: 'u',
        withdrawnAt: 'invalid',
      }),
    ).map((error) => error.property),
  ).toContain('withdrawnAt');
});
