import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ReserveBudgetCommand,
  SubmitTimesheetCommand,
} from '../../../application/time-tracking/time-tracking.commands';
import { TimeTrackingController } from './time-tracking.controller';
const actor = {
  userId: 'user',
  issuer: 'issuer',
  permissions: new Set<string>(),
};
const project = '00000000-0000-4000-8000-000000000001';
const make = (env: Record<string, string> = {}) => {
  const execute = jest.fn();
  const controller = new TimeTrackingController(
    { execute } as unknown as CommandBus,
    {} as QueryBus,
    { get: (key: string) => env[key] } as unknown as ConfigService,
  );
  return { execute, controller };
};
it('maps flat submit input to command', () => {
  const { execute, controller } = make();
  controller.submit({ projectId: project, weekStart: '2026-11-23' }, actor);
  expect(execute).toHaveBeenCalledWith(
    new SubmitTimesheetCommand(actor, project, '2026-11-23'),
  );
});
describe('reserveBudget caller check', () => {
  const input = {
    subject: { type: 'timesheet' as const, id: project },
    deciderId: 'sm',
  };
  const system = { ...actor, userId: 'system:w-manage-approval' };
  it('accepts the approval service and maps the request id', () => {
    const { execute, controller } = make();
    controller.reserveBudget(input, system, 'req-1');
    expect(execute).toHaveBeenCalledWith(
      new ReserveBudgetCommand('req-1', project, 'sm'),
    );
  });
  it('rejects end users and other callers', () => {
    const { execute, controller } = make();
    expect(() => controller.reserveBudget(input, actor, 'req-1')).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
    expect(execute).not.toHaveBeenCalled();
  });
  it('honours the configured caller and requires a request id', () => {
    const { controller } = make({ BUDGET_CHECK_CALLER_SUB: 'system:other' });
    expect(() => controller.reserveBudget(input, system, 'req-1')).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
    const ok = make().controller;
    expect(() => ok.reserveBudget(input, system, undefined)).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  });
});
