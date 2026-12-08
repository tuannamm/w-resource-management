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
  UserLabelReaderPort,
} from './ports';
import type {
  TimesheetSubmittedPublisher,
  TransactionRunner,
} from '../ports/task-completion.ports';
import { requireOwnedEntry } from './require-records';
import { requireWeekUnlocked, validateEntry } from './entry-rules';
import { entryView, timesheetView } from './time-tracking.views';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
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
const MAX_USER_LABEL_LENGTH = 170;

export class SubmitTimesheetHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
    private readonly userLabels: UserLabelReaderPort,
    private readonly events: TimesheetSubmittedPublisher,
  ) {}
  async execute({ actor, weekStart }: SubmitTimesheetCommand) {
    requireMonday(weekStart);
    const resolved = (await this.userLabels.readLabel(actor.userId))?.trim();
    const userLabel = (
      resolved && resolved.length > 0 ? resolved : actor.userId
    ).slice(0, MAX_USER_LABEL_LENGTH);
    return this.uow.run(async () => {
      const stored = await this.repository.sheetForWeek(
        actor.userId,
        weekStart,
      );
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
      await this.repository.saveSheet(sheet, stored?.version ?? 0);
      await this.events.publish({
        timesheetId: sheet.id,
        userId: sheet.userId,
        weekStart: sheet.weekStart,
        userLabel,
      });
      return timesheetView(
        this.repository,
        sheet,
        actor.userId,
        weekStart,
        false,
      );
    });
  }
}
