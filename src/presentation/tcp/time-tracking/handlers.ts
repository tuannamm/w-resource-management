import { Inject } from '@nestjs/common';
import { CommandHandler, QueryHandler } from '@nestjs/cqrs';
import {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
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
  ) {
    super(repository, clock, ids);
  }
}
@CommandHandler(Commands.ApproveTimesheetCommand)
export class NestApproveTimesheetHandler
  extends CommandHandlers.ApproveTimesheetHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(Clock) clock: Clock,
  ) {
    super(repository, clock);
  }
}
@CommandHandler(Commands.RejectTimesheetCommand)
export class NestRejectTimesheetHandler
  extends CommandHandlers.RejectTimesheetHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(Clock) clock: Clock,
  ) {
    super(repository, clock);
  }
}
@CommandHandler(Commands.ReopenTimesheetCommand)
export class NestReopenTimesheetHandler
  extends CommandHandlers.ReopenTimesheetHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(Clock) clock: Clock,
  ) {
    super(repository, clock);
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
  NestApproveTimesheetHandler,
  NestRejectTimesheetHandler,
  NestReopenTimesheetHandler,
  NestListMyTimeEntriesHandler,
  NestListProjectTimeEntriesHandler,
  NestGetMyTimesheetHandler,
  NestGetTimesheetHandler,
  NestListTimesheetsHandler,
];
