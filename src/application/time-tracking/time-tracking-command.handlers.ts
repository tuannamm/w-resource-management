import {
  requireMonday,
  transition,
  weekOf,
  type Timesheet,
} from '../../domain/time-tracking/time-tracking';
import type {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from './ports';
import { requireOwnedEntry, requireTimesheet } from './require-records';
import { requireWeekUnlocked, validateEntry } from './entry-rules';
import { entryView, timesheetView } from './time-tracking.views';
import { reviewedSheet } from './timesheet-review';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
  ApproveTimesheetCommand,
  RejectTimesheetCommand,
  ReopenTimesheetCommand,
} from './time-tracking.commands';
export class CreateTimeEntryHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}
  async execute({ actor, input, key }: CreateTimeEntryCommand) {
    if (key) {
      const existing = await this.repository.idempotentEntry(actor.userId, key);
      if (existing) return entryView(existing);
    }
    await validateEntry(this.repository, this.facts, this.clock, actor, input);
    const now = this.clock.now();
    return entryView(
      await this.repository.createEntry({
        ...input,
        id: this.ids.next(),
        userId: actor.userId,
        createdBy: actor.userId,
        taskId: input.taskId ?? null,
        billable: input.billable ?? false,
        weekStart: weekOf(input.workDate),
        ...(key ? { idempotencyKey: key } : {}),
        createdAt: now,
        updatedAt: now,
      }),
    );
  }
}
export class UpdateTimeEntryHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
    private readonly clock: Clock,
  ) {}
  async execute({ actor, id, patch }: UpdateTimeEntryCommand) {
    const old = await requireOwnedEntry(this.repository, actor, id);
    await requireWeekUnlocked(this.repository, actor.userId, old.weekStart);
    const input = {
      ...old,
      ...patch,
      taskId: patch.taskId ?? old.taskId ?? undefined,
    };
    await validateEntry(
      this.repository,
      this.facts,
      this.clock,
      actor,
      input,
      id,
    );
    const next = {
      ...input,
      taskId: input.taskId ?? null,
      weekStart: weekOf(input.workDate),
      updatedAt: this.clock.now(),
    };
    await this.repository.updateEntry(next);
    return entryView(next);
  }
}
export class DeleteTimeEntryHandler {
  constructor(private readonly repository: TimeTrackingRepository) {}
  async execute({ actor, id }: DeleteTimeEntryCommand) {
    const entry = await requireOwnedEntry(this.repository, actor, id);
    await requireWeekUnlocked(this.repository, actor.userId, entry.weekStart);
    // Hard delete removes the key too; retrying that key creates a new entry (no tombstone).
    await this.repository.deleteEntry(id, actor.userId);
  }
}
export class SubmitTimesheetHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}
  async execute({ actor, weekStart }: SubmitTimesheetCommand) {
    requireMonday(weekStart);
    const stored = await this.repository.sheetForWeek(actor.userId, weekStart);
    transition(stored?.status ?? 'draft', 'submitted');
    const now = this.clock.now();
    const sheet: Timesheet = {
      id: stored?.id ?? this.ids.next(),
      userId: actor.userId,
      weekStart,
      status: 'submitted',
      submittedAt: now,
      createdAt: stored?.createdAt ?? now,
      updatedAt: now,
      version: (stored?.version ?? 0) + 1,
    };
    // Standalone Mongo has no transaction spanning this write and an entry write; the contract accepts that race.
    await this.repository.saveSheet(sheet, stored?.version ?? 0);
    return timesheetView(
      this.repository,
      sheet,
      actor.userId,
      weekStart,
      false,
    );
  }
}
export class ApproveTimesheetHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly clock: Clock,
  ) {}
  async execute({ actor, id, note }: ApproveTimesheetCommand) {
    const sheet = await requireTimesheet(this.repository, id);
    const next = reviewedSheet(
      sheet,
      actor,
      this.clock.now(),
      'approved',
      note,
    );
    await this.repository.saveSheet(next, sheet.version);
    return timesheetView(
      this.repository,
      next,
      sheet.userId,
      sheet.weekStart,
      false,
    );
  }
}
export class RejectTimesheetHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly clock: Clock,
  ) {}
  async execute({ actor, id, note }: RejectTimesheetCommand) {
    const sheet = await requireTimesheet(this.repository, id);
    const next = reviewedSheet(
      sheet,
      actor,
      this.clock.now(),
      'rejected',
      note,
    );
    await this.repository.saveSheet(next, sheet.version);
    return timesheetView(
      this.repository,
      next,
      sheet.userId,
      sheet.weekStart,
      false,
    );
  }
}
export class ReopenTimesheetHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly clock: Clock,
  ) {}
  async execute({ actor, id }: ReopenTimesheetCommand) {
    const sheet = await requireTimesheet(this.repository, id);
    const next = reviewedSheet(
      sheet,
      actor,
      this.clock.now(),
      'draft',
      undefined,
    );
    await this.repository.saveSheet(next, sheet.version);
    return timesheetView(
      this.repository,
      next,
      sheet.userId,
      sheet.weekStart,
      false,
    );
  }
}
