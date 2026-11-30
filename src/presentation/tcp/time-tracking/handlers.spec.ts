import {
  FakeClock,
  FakeFacts,
  FakeIds,
  FakeRepository,
} from '../../../application/time-tracking/fakes.spec';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  SubmitTimesheetCommand,
  ApproveTimesheetCommand,
} from '../../../application/time-tracking/time-tracking.commands';
import { GetMyTimesheetQuery } from '../../../application/time-tracking/time-tracking.queries';
import {
  NestCreateTimeEntryHandler,
  NestUpdateTimeEntryHandler,
  NestGetMyTimesheetHandler,
  NestSubmitTimesheetHandler,
  NestApproveTimesheetHandler,
} from './handlers';
import { timeTrackingRpcError } from './error.filter';
import { Test } from '@nestjs/testing';
import { CommandBus, CqrsModule } from '@nestjs/cqrs';
import {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from '../../../application/time-tracking/ports';
import { TIME_TRACKING_HANDLERS } from './handlers';
import { DomainError } from '../../../domain/errors/domain-error';
import { actorOf } from '../dto/actor.mapper';
it('Nest adapters inherit application behavior and receive ports directly', async () => {
  const repo = new FakeRepository();
  const facts = new FakeFacts();
  const clock = new FakeClock();
  const ids = new FakeIds();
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
  const sheet = await new NestSubmitTimesheetHandler(repo, clock, ids).execute(
    new SubmitTimesheetCommand(actor, '2026-11-30'),
  );
  expect(
    await new NestApproveTimesheetHandler(repo, clock).execute(
      new ApproveTimesheetCommand(
        { userId: 'reviewer', permissions: new Set() },
        sheet.id!,
      ),
    ),
  ).toMatchObject({ status: 'approved', version: 2 });
});
it.each([
  ['PROJECT_NOT_FOUND', 404],
  ['TIME_ENTRY_NOT_FOUND', 404],
  ['TIMESHEET_NOT_FOUND', 404],
  ['CONCURRENT_UPDATE', 409],
  ['TIMESHEET_LOCKED', 409],
  ['DAILY_LIMIT_EXCEEDED', 409],
  ['INVALID_WEEK', 400],
  ['SELF_APPROVAL_FORBIDDEN', 403],
])('maps %s to %s', (code, statusCode) => {
  expect(
    timeTrackingRpcError(
      new DomainError(String(code), 'Business operation failed'),
    ),
  ).toMatchObject({ code, statusCode });
});
it('maps unauthenticated callers to 401', () => {
  try {
    actorOf({
      params: {},
      query: {},
      meta: { requestId: 'r', operationId: 'x', project: 'p' },
    });
  } catch (error) {
    expect(timeTrackingRpcError(error)).toMatchObject({
      code: 'UNAUTHENTICATED',
      statusCode: 401,
    });
  }
});

it('registers inherited execute methods on the Nest command bus with port tokens', async () => {
  const module = await Test.createTestingModule({
    imports: [CqrsModule.forRoot()],
    providers: [
      ...TIME_TRACKING_HANDLERS,
      { provide: TimeTrackingRepository, useValue: new FakeRepository() },
      { provide: ProjectFactsPort, useValue: new FakeFacts() },
      { provide: Clock, useValue: new FakeClock() },
      { provide: IdGenerator, useValue: new FakeIds() },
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
  }
});
