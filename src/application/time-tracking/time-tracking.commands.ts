import type { Actor } from '../../domain/time-tracking/time-tracking';
import type { EntryInput, EntryPatch } from './entry-input';
export class CreateTimeEntryCommand {
  constructor(
    readonly actor: Actor,
    readonly input: EntryInput,
    readonly key?: string,
  ) {}
}
export class UpdateTimeEntryCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly patch: EntryPatch,
  ) {}
}
export class DeleteTimeEntryCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
/** The project manager submits the project's timesheet for one week. */
export class SubmitTimesheetCommand {
  constructor(
    readonly actor: Actor,
    readonly projectId: string,
    readonly weekStart: string,
    readonly includeApproved: boolean = false,
  ) {}
}
/** An SM adds an entry (owned by the SM) while reviewing a submitted timesheet. */
export class ReviewAddEntryCommand {
  constructor(
    readonly actor: Actor,
    readonly timesheetId: string,
    readonly input: Omit<EntryInput, 'projectId'>,
  ) {}
}
export class ReviewUpdateEntryCommand {
  constructor(
    readonly actor: Actor,
    readonly timesheetId: string,
    readonly entryId: string,
    readonly patch: EntryPatch,
  ) {}
}
export class ReviewDeleteEntryCommand {
  constructor(
    readonly actor: Actor,
    readonly timesheetId: string,
    readonly entryId: string,
  ) {}
}
/** Service-to-service pre-approval check; the caller is a system actor, not a user. */
export class ReserveBudgetCommand {
  constructor(
    readonly requestId: string,
    readonly timesheetId: string,
    readonly deciderId: string,
  ) {}
}
