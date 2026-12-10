import { CommandBus as OutgoingCommandBus } from '@lib-infrastructure/events';
import { CreateApprovalRequestCommand } from '../../../infrastructure/commands';
import {
  FakeClock,
  FakeFacts,
  FakeIds,
  FakeBudget,
  FakeRepository,
} from '../../../application/time-tracking/fakes.spec';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  SubmitTimesheetCommand,
} from '../../../application/time-tracking/time-tracking.commands';
import { GetProjectWeekQuery } from '../../../application/time-tracking/time-tracking.queries';
import {
  NestCreateTimeEntryHandler,
  NestUpdateTimeEntryHandler,
  NestGetProjectWeekHandler,
  NestSubmitTimesheetHandler,
} from './handlers';
import { rpcError as timeTrackingRpcError } from '../filters/resource-error.filter';
import { Test } from '@nestjs/testing';
import { CommandBus, CqrsModule, EventBus } from '@nestjs/cqrs';
import { UnitOfWork } from '@lib-infrastructure/database';
import {
  ApprovalRevisionPort,
  BudgetRepository,
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from '../../../application/time-tracking/ports';
import { TimesheetSubmittedEvent } from '../../../infrastructure/events/timesheet-submitted.event';
import { TIME_TRACKING_HANDLERS } from './handlers';
import { ConfigService } from '@nestjs/config';
import { DomainError } from '../../../domain/errors/domain-error';
it('Nest adapters inherit application behavior and receive ports directly', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-resource-management';
  try {
    const repo = new FakeRepository();
    const facts = new FakeFacts();
    const clock = new FakeClock();
    const ids = new FakeIds();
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
    const pm = { userId: 'pm', permissions: new Set<string>() };
    const created = await new NestCreateTimeEntryHandler(
      repo,
      facts,
      clock,
      ids,
      uow,
    ).execute(
      new CreateTimeEntryCommand(actor, {
        projectId: 'project',
        taskId: 'task',
        workDate: '2026-11-30',
        durationMinutes: 45,
      }),
    );
    expect(
      await new NestUpdateTimeEntryHandler(
        repo,
        facts,
        clock,
        ids,
        uow,
      ).execute(
        new UpdateTimeEntryCommand(actor, created.id, { note: 'done' }),
      ),
    ).toMatchObject({ durationMinutes: 45, note: 'done' });
    expect(
      await new NestGetProjectWeekHandler(repo, facts).execute(
        new GetProjectWeekQuery(actor, 'project', '2026-11-30'),
      ),
    ).toMatchObject({ totalMinutes: 45 });
    const sheet = await new NestSubmitTimesheetHandler(
      repo,
      facts,
      clock,
      ids,
      uow,
      { nextApprovalRevision: async () => 7 },
      eventBus,
      { send } as unknown as OutgoingCommandBus,
    ).execute(new SubmitTimesheetCommand(pm, 'project', '2026-11-30'));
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
        label: 'Timesheet Project tuần 2026-11-30',
      },
      scope: { projectId: 'project', label: 'Project' },
      scopeRevision: 7,
      approvers: [],
    });
    expect(published[0]).toBeInstanceOf(TimesheetSubmittedEvent);
    expect((published[0] as TimesheetSubmittedEvent).data).toEqual({
      entityVersion: 1,
      timesheetId: sheet.id,
      projectId: 'project',
      projectName: 'Project',
      weekStart: '2026-11-30',
      submittedBy: 'pm',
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
  ['TIMESHEET_NOT_SUBMITTED', 409],
  ['NOT_PROJECT_MANAGER', 403],
  ['ENTRY_REVIEWED_BY_SM', 403],
  ['INVALID_DURATION', 400],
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
      { provide: BudgetRepository, useValue: new FakeBudget() },
      {
        provide: ApprovalRevisionPort,
        useValue: { nextApprovalRevision: async () => 1 },
      },
      { provide: ConfigService, useValue: { get: () => undefined } },
      {
        provide: UnitOfWork,
        useValue: { run: <T>(fn: () => Promise<T>) => fn() },
      },
    ],
  }).compile();
  await module.init();
  try {
    await expect(
      module
        .get(CommandBus)
        .execute(
          new SubmitTimesheetCommand(
            { userId: 'pm', permissions: new Set() },
            'project',
            '2026-11-30',
          ),
        ),
    ).rejects.toMatchObject({ code: 'TIMESHEET_EMPTY' });
  } finally {
    await module.close();
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
});
