import { Inject } from '@nestjs/common';
import { CommandHandler, EventBus, QueryHandler } from '@nestjs/cqrs';
import { CommandBus } from '@lib-infrastructure/events';
import { CreateApprovalRequestCommand } from '../../../infrastructure/commands';
import { timesheetSubjectLabel } from '../../../infrastructure/events/timesheet-submitted.event';
import { UnitOfWork } from '@lib-infrastructure/database';
import { TimesheetSubmittedEvent } from '../../../infrastructure/events/timesheet-submitted.event';
import { ConfigService } from '@nestjs/config';
import {
  ApprovalRevisionPort,
  BudgetRepository,
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from '../../../application/time-tracking/ports';
import * as Commands from '../../../application/time-tracking/time-tracking.commands';
import * as Queries from '../../../application/time-tracking/time-tracking.queries';
import * as CommandHandlers from '../../../application/time-tracking/time-tracking-command.handlers';
import * as ReviewHandlers from '../../../application/time-tracking/review-command.handlers';
import * as BudgetHandlers from '../../../application/time-tracking/budget.handlers';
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
    uow: UnitOfWork,
  ) {
    super(repository, facts, clock, ids, uow);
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
    @Inject(IdGenerator) ids: IdGenerator,
    uow: UnitOfWork,
  ) {
    super(repository, facts, clock, ids, uow);
  }
}
@CommandHandler(Commands.DeleteTimeEntryCommand)
export class NestDeleteTimeEntryHandler
  extends CommandHandlers.DeleteTimeEntryHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(Clock) clock: Clock,
    @Inject(IdGenerator) ids: IdGenerator,
    uow: UnitOfWork,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
  ) {
    super(repository, clock, ids, uow, facts);
  }
}
@CommandHandler(Commands.SubmitTimesheetCommand)
export class NestSubmitTimesheetHandler
  extends CommandHandlers.SubmitTimesheetHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
    @Inject(Clock) clock: Clock,
    @Inject(IdGenerator) ids: IdGenerator,
    uow: UnitOfWork,
    @Inject(ApprovalRevisionPort) revisions: ApprovalRevisionPort,
    eventBus: EventBus,
    commandBus: CommandBus,
  ) {
    super(repository, facts, clock, ids, uow, revisions, {
      publish: async (data) => {
        await eventBus.publish(new TimesheetSubmittedEvent(data));
        // The policy resolves approvers from approvals:decide at decision time.
        commandBus.send(
          new CreateApprovalRequestCommand({
            subject: {
              type: 'timesheet',
              id: data.timesheetId,
              label: timesheetSubjectLabel(data.projectName, data.weekStart),
            },
            scope: {
              type: 'project',
              id: data.projectId,
              label: data.projectName,
            },
            participants: {},
          }),
        );
      },
    });
  }
}
@CommandHandler(Commands.ReviewAddEntryCommand)
export class NestReviewAddEntryHandler
  extends ReviewHandlers.ReviewAddEntryHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(BudgetRepository) budget: BudgetRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
    @Inject(Clock) clock: Clock,
    uow: UnitOfWork,
    @Inject(IdGenerator) ids: IdGenerator,
  ) {
    super(repository, budget, facts, clock, uow, ids);
  }
}
@CommandHandler(Commands.ReviewUpdateEntryCommand)
export class NestReviewUpdateEntryHandler
  extends ReviewHandlers.ReviewUpdateEntryHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(BudgetRepository) budget: BudgetRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
    @Inject(Clock) clock: Clock,
    uow: UnitOfWork,
  ) {
    super(repository, budget, facts, clock, uow);
  }
}
@CommandHandler(Commands.ReviewDeleteEntryCommand)
export class NestReviewDeleteEntryHandler
  extends ReviewHandlers.ReviewDeleteEntryHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(BudgetRepository) budget: BudgetRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
    @Inject(Clock) clock: Clock,
    uow: UnitOfWork,
  ) {
    super(repository, budget, facts, clock, uow);
  }
}
@CommandHandler(Commands.ReserveBudgetCommand)
export class NestReserveBudgetHandler
  extends BudgetHandlers.ReserveBudgetHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(BudgetRepository) budget: BudgetRepository,
    @Inject(Clock) clock: Clock,
    uow: UnitOfWork,
    config: ConfigService,
  ) {
    super(
      repository,
      budget,
      clock,
      uow,
      Number(config.get('BUDGET_RESERVATION_TTL_MS')) ||
        BudgetHandlers.DEFAULT_RESERVATION_TTL_MS,
    );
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
@QueryHandler(Queries.GetProjectWeekQuery)
export class NestGetProjectWeekHandler
  extends QueryHandlers.GetProjectWeekHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
  ) {
    super(repository, facts);
  }
}
@QueryHandler(Queries.GetTimesheetQuery)
export class NestGetTimesheetHandler extends QueryHandlers.GetTimesheetHandler {
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
  ) {
    super(repository, facts);
  }
}
@QueryHandler(Queries.GetBudgetImpactQuery)
export class NestGetBudgetImpactHandler
  extends QueryHandlers.GetBudgetImpactHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(BudgetRepository) budget: BudgetRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
  ) {
    super(repository, budget, facts);
  }
}
@QueryHandler(Queries.ListProjectTimesheetsQuery)
export class NestListProjectTimesheetsHandler
  extends QueryHandlers.ListProjectTimesheetsHandler
{
  constructor(
    @Inject(TimeTrackingRepository) repository: TimeTrackingRepository,
    @Inject(ProjectFactsPort) facts: ProjectFactsPort,
  ) {
    super(repository, facts);
  }
}
export const TIME_TRACKING_HANDLERS = [
  NestCreateTimeEntryHandler,
  NestUpdateTimeEntryHandler,
  NestDeleteTimeEntryHandler,
  NestSubmitTimesheetHandler,
  NestReviewAddEntryHandler,
  NestReviewUpdateEntryHandler,
  NestReviewDeleteEntryHandler,
  NestReserveBudgetHandler,
  NestListMyTimeEntriesHandler,
  NestListProjectTimeEntriesHandler,
  NestGetProjectWeekHandler,
  NestGetTimesheetHandler,
  NestGetBudgetImpactHandler,
  NestListProjectTimesheetsHandler,
];
