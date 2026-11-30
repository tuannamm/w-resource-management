import type {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from './ports';
import {
  CreateTimeEntryHandler,
  UpdateTimeEntryHandler,
  DeleteTimeEntryHandler,
  SubmitTimesheetHandler,
  ApproveTimesheetHandler,
  RejectTimesheetHandler,
  ReopenTimesheetHandler,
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
) {
  return {
    create: new CreateTimeEntryHandler(repository, facts, clock, ids),
    update: new UpdateTimeEntryHandler(repository, facts, clock),
    delete: new DeleteTimeEntryHandler(repository),
    submit: new SubmitTimesheetHandler(repository, clock, ids),
    approve: new ApproveTimesheetHandler(repository, clock),
    reject: new RejectTimesheetHandler(repository, clock),
    reopen: new ReopenTimesheetHandler(repository, clock),
    listMine: new ListMyTimeEntriesHandler(repository),
    listByProject: new ListProjectTimeEntriesHandler(repository, facts),
    getMine: new GetMyTimesheetHandler(repository),
    get: new GetTimesheetHandler(repository),
    list: new ListTimesheetsHandler(repository),
  };
}
