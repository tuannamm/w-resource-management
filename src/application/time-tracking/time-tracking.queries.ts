import type { Actor } from '../../domain/time-tracking/time-tracking';
import type { PageRequest } from '../ports/resource.ports';
import type { SheetFilter } from './ports';
export class ListMyTimeEntriesQuery {
  constructor(
    readonly actor: Actor,
    readonly from: string,
    readonly to: string,
    readonly page: PageRequest = {},
  ) {}
}
export class ListProjectTimeEntriesQuery {
  constructor(
    readonly actor: Actor,
    readonly projectId: string,
    readonly from: string,
    readonly to: string,
    readonly userId?: string,
    readonly page: PageRequest = {},
  ) {}
}
/** The project's week as a timesheet view; a week never submitted reads as a draft. */
export class GetProjectWeekQuery {
  constructor(
    readonly actor: Actor,
    readonly projectId: string,
    readonly weekStart: string,
  ) {}
}
export class GetTimesheetQuery {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
export class GetBudgetImpactQuery {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
export class ListProjectTimesheetsQuery {
  constructor(
    readonly actor: Actor,
    readonly filter: SheetFilter,
  ) {}
}
