import 'reflect-metadata';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  ReopenTimesheetCommand,
  SubmitTimesheetCommand,
} from '../../../application/time-tracking/time-tracking.commands';
import type { GatewayRequest } from '../contracts/gateway.contracts';
import { TimeTrackingController } from './time-tracking.controller';

const id = '00000000-0000-4000-8000-000000000001';
const request = (params: Record<string, string>, body?: unknown) =>
  ({
    params,
    query: {},
    ...(body === undefined ? {} : { body }),
    user: { sub: id, permissions: [] },
    meta: { requestId: 'r', operationId: 'op', project: 'p' },
  }) as GatewayRequest;

describe('TimeTrackingController body-less operations', () => {
  const execute = jest.fn().mockResolvedValue({ ok: true });
  const controller = new TimeTrackingController(
    { execute } as unknown as CommandBus,
    {} as QueryBus,
  );
  beforeEach(() => execute.mockClear());

  const cases = [
    [
      'submit',
      (body?: unknown) =>
        controller.submit(request({ weekStart: '2026-11-23' }, body)),
      SubmitTimesheetCommand,
    ],
    [
      'reopen',
      (body?: unknown) => controller.reopen(request({ timesheetId: id }, body)),
      ReopenTimesheetCommand,
    ],
  ] as const;

  it.each(cases)(
    '%s accepts a missing, null or empty body',
    async (_n, call, command) => {
      for (const body of [undefined, null, {}]) {
        execute.mockClear();
        await call(body);
        expect(execute).toHaveBeenCalledWith(expect.any(command));
      }
    },
  );

  it.each(cases)('%s rejects unknown body fields', async (_n, call) => {
    await expect(call({ note: 'x' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { fields: ['note'] },
    });
    await expect(call('text')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
