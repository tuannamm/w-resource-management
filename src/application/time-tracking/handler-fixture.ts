import type {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
  UserLabelReaderPort,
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
  ListMyTimeEntriesHandler,
  ListProjectTimeEntriesHandler,
  GetMyTimesheetHandler,
  GetTimesheetHandler,
  ListTimesheetsHandler,
} from './time-tracking-query.handlers';
// Shared test wiring; assertions invoke the individual pure handlers directly.
export function makeHandlers(
  repository: TimeTrackingRepository,
  facts: ProjectFactsPort,
  clock: Clock,
  ids: IdGenerator,
  options?: {
    uow?: TransactionRunner;
    userLabels?: UserLabelReaderPort;
    events?: TimesheetSubmittedPublisher;
  },
) {
  const uow: TransactionRunner = options?.uow ?? { run: (fn) => fn() };
  const userLabels: UserLabelReaderPort = options?.userLabels ?? {
    readLabel: async () => null,
    readLabelSnapshot: async () => ({ label: null, profileVersion: 0 }),
  };
  const events: TimesheetSubmittedPublisher = options?.events ?? {
    publish: () => undefined,
  };
  return {
    create: new CreateTimeEntryHandler(repository, facts, clock, ids),
    update: new UpdateTimeEntryHandler(repository, facts, clock),
    delete: new DeleteTimeEntryHandler(repository),
    submit: new SubmitTimesheetHandler(
      repository,
      clock,
      ids,
      uow,
      userLabels,
      events,
    ),
    listMine: new ListMyTimeEntriesHandler(repository),
    listByProject: new ListProjectTimeEntriesHandler(repository, facts),
    getMine: new GetMyTimesheetHandler(repository),
    get: new GetTimesheetHandler(repository),
    list: new ListTimesheetsHandler(repository),
  };
}
