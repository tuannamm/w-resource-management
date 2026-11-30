import 'reflect-metadata';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  SubmitTimesheetCommand,
  ReopenTimesheetCommand,
} from '../../../application/time-tracking/time-tracking.commands';
import { TimeTrackingController } from './time-tracking.controller';
const actor = {
  userId: 'user',
  issuer: 'issuer',
  permissions: new Set<string>(),
};
it('maps flat submit and reopen inputs to commands', () => {
  const execute = jest.fn();
  const controller = new TimeTrackingController(
    { execute } as unknown as CommandBus,
    {} as QueryBus,
  );
  controller.submit({ weekStart: '2026-11-23' }, actor);
  expect(execute).toHaveBeenCalledWith(
    new SubmitTimesheetCommand(actor, '2026-11-23'),
  );
  controller.reopen({ timesheetId: 'id' }, actor);
  expect(execute).toHaveBeenCalledWith(new ReopenTimesheetCommand(actor, 'id'));
});
