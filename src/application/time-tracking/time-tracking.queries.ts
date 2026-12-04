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
export class GetMyTimesheetQuery {
  constructor(
    readonly actor: Actor,
    readonly weekStart: string,
  ) {}
}
export class GetTimesheetQuery {
  constructor(readonly id: string) {}
}
export class ListTimesheetsQuery {
  constructor(readonly filter: SheetFilter) {}
}
