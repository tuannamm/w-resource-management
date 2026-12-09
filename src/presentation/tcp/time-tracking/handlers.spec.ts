import { CommandBus as OutgoingCommandBus } from '@lib-infrastructure/events';
import { CreateApprovalRequestCommand } from '../../../infrastructure/commands';
import {
  FakeClock,
  FakeFacts,
  FakeIds,
  FakeRepository,
  FakeUserLabels,
} from '../../../application/time-tracking/fakes.spec';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  SubmitTimesheetCommand,
} from '../../../application/time-tracking/time-tracking.commands';
import { GetMyTimesheetQuery } from '../../../application/time-tracking/time-tracking.queries';
import {
  NestCreateTimeEntryHandler,
  NestUpdateTimeEntryHandler,
  NestGetMyTimesheetHandler,
  NestSubmitTimesheetHandler,
} from './handlers';
import { rpcError as timeTrackingRpcError } from '../filters/resource-error.filter';
import { Test } from '@nestjs/testing';
import { CommandBus, CqrsModule, EventBus } from '@nestjs/cqrs';
import { UnitOfWork } from '@lib-infrastructure/database';
import {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
  UserLabelReaderPort,
} from '../../../application/time-tracking/ports';
import { TimesheetSubmittedEvent } from '../../../infrastructure/events/timesheet-submitted.event';
import { TIME_TRACKING_HANDLERS } from './handlers';
import { DomainError } from '../../../domain/errors/domain-error';
it('Nest adapters inherit application behavior and receive ports directly', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-resource-management';
  try {
    const repo = new FakeRepository();
    const facts = new FakeFacts();
    const clock = new FakeClock();
    const ids = new FakeIds();
    const userLabels = new FakeUserLabels();
    userLabels.labels.set('owner', 'Owner Name');
    const published: unknown[] = [];
    let active = false;
    const uow = {
      run: async <T>(fn: () => Promise<T>) => {
        active = true;
        try {
          return await fn();
        } finally {
          active = false;
        }
      },
    } as UnitOfWork;
    const send = jest.fn((_command: unknown) => {
      expect(active).toBe(true);
    });
    const eventBus = {
      publish: (event: unknown) => {
        published.push(event);
      },
    } as unknown as EventBus;
    const actor = { userId: 'owner', permissions: new Set<string>() };
    const created = await new NestCreateTimeEntryHandler(
      repo,
      facts,
      clock,
      ids,
    ).execute(
      new CreateTimeEntryCommand(actor, {
        projectId: 'project',
        workDate: '2026-11-30',
        durationMinutes: 42,
      }),
    );
    expect(
      await new NestUpdateTimeEntryHandler(repo, facts, clock).execute(
        new UpdateTimeEntryCommand(actor, created.id, { note: 'done' }),
      ),
    ).toMatchObject({ durationMinutes: 42, note: 'done' });
    expect(
      await new NestGetMyTimesheetHandler(repo).execute(
        new GetMyTimesheetQuery(actor, '2026-11-30'),
      ),
    ).toMatchObject({ totalMinutes: 42 });
    const sheet = await new NestSubmitTimesheetHandler(
      repo,
      clock,
      ids,
      uow,
      userLabels,
      eventBus,
      { send } as unknown as OutgoingCommandBus,
    ).execute(new SubmitTimesheetCommand(actor, '2026-11-30'));
    expect(sheet).toMatchObject({ status: 'submitted', version: 1 });
    expect(published).toHaveLength(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBeInstanceOf(CreateApprovalRequestCommand);
    expect(
      (send.mock.calls[0][0] as CreateApprovalRequestCommand).data,
    ).toEqual({
      subject: {
        type: 'timesheet',
        id: sheet.id,
        label: 'Timesheet Owner Name tuần 2026-11-30',
      },
      approvers: [],
    });
    expect(published[0]).toBeInstanceOf(TimesheetSubmittedEvent);
    expect((published[0] as TimesheetSubmittedEvent).data).toEqual({
      timesheetId: sheet.id,
      userId: 'owner',
      weekStart: '2026-11-30',
      userLabel: 'Owner Name',
    });
  } finally {
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
});
it.each([
  ['PROJECT_NOT_FOUND', 404],
  ['TIME_ENTRY_NOT_FOUND', 404],
  ['TIMESHEET_NOT_FOUND', 404],
  ['CONCURRENT_UPDATE', 409],
  ['TIMESHEET_LOCKED', 409],
  ['DAILY_LIMIT_EXCEEDED', 409],
  ['INVALID_WEEK', 400],
])('maps %s to %s', (code, statusCode) => {
  expect(
    timeTrackingRpcError(
      new DomainError(String(code), 'Business operation failed'),
    ),
  ).toMatchObject({ code, statusCode });
});
it('registers inherited execute methods on the Nest command bus with port tokens', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-resource-management';
  const module = await Test.createTestingModule({
    imports: [CqrsModule.forRoot()],
    providers: [
      ...TIME_TRACKING_HANDLERS,
      { provide: OutgoingCommandBus, useValue: { send: jest.fn() } },
      { provide: TimeTrackingRepository, useValue: new FakeRepository() },
      { provide: ProjectFactsPort, useValue: new FakeFacts() },
      { provide: Clock, useValue: new FakeClock() },
      { provide: IdGenerator, useValue: new FakeIds() },
      { provide: UserLabelReaderPort, useValue: new FakeUserLabels() },
      {
        provide: UnitOfWork,
        useValue: { run: <T>(fn: () => Promise<T>) => fn() },
      },
    ],
  }).compile();
  await module.init();
  try {
    const result = await module
      .get(CommandBus)
      .execute(
        new SubmitTimesheetCommand(
          { userId: 'owner', permissions: new Set() },
          '2026-11-30',
        ),
      );
    expect(result).toMatchObject({
      status: 'submitted',
      totalMinutes: 0,
      version: 1,
    });
  } finally {
    await module.close();
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
});
