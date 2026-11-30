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
export class SubmitTimesheetCommand {
  constructor(
    readonly actor: Actor,
    readonly weekStart: string,
  ) {}
}
export class ApproveTimesheetCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly note?: string,
  ) {}
}
export class RejectTimesheetCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly note: string,
  ) {}
}
export class ReopenTimesheetCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
