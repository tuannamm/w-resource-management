import type {
  ApprovalRequestStatusPort,
  ApprovalRevisionPort,
  BudgetRepository,
  Clock,
  IdGenerator,
  ProjectFactsPort,
  SafeWarningLogger,
  TimeTrackingRepository,
} from './ports';
import type {
  TimesheetSubmittedPublisher,
  TransactionRunner,
} from '../ports/task-completion.ports';
import {
  CreateTimeEntryHandler,
  UpdateTimeEntryHandler,
  DeleteTimeEntryHandler,
  SubmitTimesheetHandler,
} from './time-tracking-command.handlers';
import {
  ReviewAddEntryHandler,
  ReviewUpdateEntryHandler,
  ReviewDeleteEntryHandler,
} from './review-command.handlers';
import {
  ReleaseExpiredReservationsHandler,
  ReserveBudgetHandler,
} from './budget.handlers';
import {
  ListMyTimeEntriesHandler,
  ListProjectTimeEntriesHandler,
  GetProjectWeekHandler,
  GetTimesheetHandler,
  GetBudgetImpactHandler,
  ListProjectTimesheetsHandler,
} from './time-tracking-query.handlers';
// Shared test wiring; assertions invoke the individual pure handlers directly.
export function makeHandlers(
  repository: TimeTrackingRepository,
  facts: ProjectFactsPort,
  clock: Clock,
  ids: IdGenerator,
  budget: BudgetRepository,
  options?: {
    uow?: TransactionRunner;
    revisions?: ApprovalRevisionPort;
    events?: TimesheetSubmittedPublisher;
    approvalStatus?: ApprovalRequestStatusPort;
    logger?: SafeWarningLogger;
    ttlMs?: number;
  },
) {
  const uow: TransactionRunner = options?.uow ?? { run: (fn) => fn() };
  let revision = 0;
  const revisions: ApprovalRevisionPort = options?.revisions ?? {
    nextApprovalRevision: async () => ++revision,
  };
  const events: TimesheetSubmittedPublisher = options?.events ?? {
    publish: () => undefined,
  };
  const approvalStatus: ApprovalRequestStatusPort = options?.approvalStatus ?? {
    status: async () => 'rejected',
  };
  return {
    create: new CreateTimeEntryHandler(repository, facts, clock, ids, uow),
    update: new UpdateTimeEntryHandler(repository, facts, clock, ids, uow),
    delete: new DeleteTimeEntryHandler(repository, clock, ids, uow, facts),
    submit: new SubmitTimesheetHandler(
      repository,
      facts,
      clock,
      ids,
      uow,
      revisions,
      events,
    ),
    reviewAdd: new ReviewAddEntryHandler(
      repository,
      budget,
      facts,
      clock,
      uow,
      ids,
    ),
    reviewUpdate: new ReviewUpdateEntryHandler(
      repository,
      budget,
      facts,
      clock,
      uow,
    ),
    reviewDelete: new ReviewDeleteEntryHandler(
      repository,
      budget,
      facts,
      clock,
      uow,
    ),
    reserve: new ReserveBudgetHandler(
      repository,
      budget,
      clock,
      uow,
      options?.ttlMs,
    ),
    release: new ReleaseExpiredReservationsHandler(
      repository,
      budget,
      clock,
      uow,
      approvalStatus,
      options?.logger,
    ),
    listMine: new ListMyTimeEntriesHandler(repository),
    listByProject: new ListProjectTimeEntriesHandler(repository, facts),
    getWeek: new GetProjectWeekHandler(repository, facts),
    get: new GetTimesheetHandler(repository, facts),
    impact: new GetBudgetImpactHandler(repository, budget, facts),
    list: new ListProjectTimesheetsHandler(repository, facts),
  };
}
