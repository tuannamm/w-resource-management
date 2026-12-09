import { Inject } from '@nestjs/common';
import { CommandHandler, EventBus, QueryHandler } from '@nestjs/cqrs';
import { CommandBus } from '@lib-infrastructure/events';
import { CreateApprovalRequestCommand } from '../../../infrastructure/commands';
import { timesheetSubjectLabel } from '../../../infrastructure/events/timesheet-submitted.event';
import { UnitOfWork } from '@lib-infrastructure/database';
import { TimesheetSubmittedEvent } from '../../../infrastructure/events/timesheet-submitted.event';
import {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
  UserLabelReaderPort,
} from '../../../application/time-tracking/ports';
import * as Commands from '../../../application/time-tracking/time-tracking.commands';
import * as Queries from '../../../application/time-tracking/time-tracking.queries';
import * as CommandHandlers from '../../../application/time-tracking/time-tracking-command.handlers';
import * as QueryHandlers from '../../../application/time-tracking/time-tracking-query.handlers';
// Nest adapters only register and inject the framework-free application handlers.
@CommandHandler(Commands.CreateTimeEntryCommand)
export class NestCreateTimeEntryHandler
  extends CommandHandlers.CreateTimeEntryHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
    @Inject(Clock) clock: Clock,
    @Inject(IdGenerator) ids: IdGenerator,
  ) {
    super(repository, facts, clock, ids);
  }
}
@CommandHandler(Commands.UpdateTimeEntryCommand)
export class NestUpdateTimeEntryHandler
  extends CommandHandlers.UpdateTimeEntryHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
    @Inject(Clock) clock: Clock,
  ) {
    super(repository, facts, clock);
  }
}
@CommandHandler(Commands.DeleteTimeEntryCommand)
export class NestDeleteTimeEntryHandler
  extends CommandHandlers.DeleteTimeEntryHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
  ) {
    super(repository);
  }
}
@CommandHandler(Commands.SubmitTimesheetCommand)
export class NestSubmitTimesheetHandler
  extends CommandHandlers.SubmitTimesheetHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(Clock) clock: Clock,
    @Inject(IdGenerator) ids: IdGenerator,
    uow: UnitOfWork,
    @Inject(UserLabelReaderPort) userLabels: UserLabelReaderPort,
    eventBus: EventBus,
    commandBus: CommandBus,
  ) {
    super(repository, clock, ids, uow, userLabels, {
      publish: async (data) => {
        await eventBus.publish(new TimesheetSubmittedEvent(data));
        commandBus.send(
          new CreateApprovalRequestCommand({
            subject: {
              type: 'timesheet',
              id: data.timesheetId,
              label: timesheetSubjectLabel(data.userLabel, data.weekStart),
            },
            approvers: [],
          }),
        );
      },
    });
  }
}
@QueryHandler(Queries.ListMyTimeEntriesQuery)
export class NestListMyTimeEntriesHandler
  extends QueryHandlers.ListMyTimeEntriesHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
  ) {
    super(repository);
  }
}
@QueryHandler(Queries.ListProjectTimeEntriesQuery)
export class NestListProjectTimeEntriesHandler
  extends QueryHandlers.ListProjectTimeEntriesHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
  ) {
    super(repository, facts);
  }
}
@QueryHandler(Queries.GetMyTimesheetQuery)
export class NestGetMyTimesheetHandler
  extends QueryHandlers.GetMyTimesheetHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
  ) {
    super(repository);
  }
}
@QueryHandler(Queries.GetTimesheetQuery)
export class NestGetTimesheetHandler extends QueryHandlers.GetTimesheetHandler {
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
  ) {
    super(repository);
  }
}
@QueryHandler(Queries.ListTimesheetsQuery)
export class NestListTimesheetsHandler
  extends QueryHandlers.ListTimesheetsHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
  ) {
    super(repository);
  }
}
export const TIME_TRACKING_HANDLERS = [
  NestCreateTimeEntryHandler,
  NestUpdateTimeEntryHandler,
  NestDeleteTimeEntryHandler,
  NestSubmitTimesheetHandler,
  NestListMyTimeEntriesHandler,
  NestListProjectTimeEntriesHandler,
  NestGetMyTimesheetHandler,
  NestGetTimesheetHandler,
  NestListTimesheetsHandler,
];
