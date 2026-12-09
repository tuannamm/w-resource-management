import {
  addDays,
  budgetImpact,
  canReviewTimesheet,
  fail,
  isParticipant,
  snapshotOf,
  sumMinutes,
  type Actor,
  type BudgetImpact,
  type EntryAdjustment,
  type TimeEntry,
  type Timesheet,
} from '../../domain/time-tracking/time-tracking';
import type { TransactionRunner } from '../ports/task-completion.ports';
import type {
  BudgetRepository,
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from './ports';
import { validateEntryFields } from './entry-rules';
import { requireTimesheet } from './require-records';
import { auditEntryView, budgetImpactView } from './time-tracking.views';
import {
  ReviewAddEntryCommand,
  ReviewDeleteEntryCommand,
  ReviewUpdateEntryCommand,
} from './time-tracking.commands';

/** Current hours of a sheet: every live entry of the project in the sheet's week. */
export async function sheetMinutes(
  repository: TimeTrackingRepository,
  sheet: Pick<Timesheet, 'projectId' | 'weekStart'>,
): Promise<number> {
  const entries = await repository.entries({
    projectId: sheet.projectId,
    from: sheet.weekStart,
    to: addDays(sheet.weekStart, 6),
  });
  return sumMinutes(entries.filter((entry) => !entry.deletedAt));
}

export async function computeBudgetImpact(
  repository: TimeTrackingRepository,
  budget: BudgetRepository,
  sheet: Timesheet,
): Promise<BudgetImpact> {
  const snapshot = await budget.snapshot(sheet.projectId);
  if (!snapshot) fail('PROJECT_NOT_FOUND');
  return budgetImpact(
    snapshot,
    sheet.id,
    await sheetMinutes(repository, sheet),
  );
}

/**
 * Shared guard of every SM edit: reviewer permission, not a participant
 * (BT-D9), sheet still `submitted`, and no reservation attached. Touching the
 * sheet row serialises the edit against a concurrent budget reservation.
 */
export abstract class ReviewEditHandler {
  constructor(
    protected readonly repository: TimeTrackingRepository,
    protected readonly budget: BudgetRepository,
    protected readonly facts: ProjectFactsPort,
    protected readonly clock: Clock,
    protected readonly uow: TransactionRunner,
  ) {}
  protected async openSheet(actor: Actor, timesheetId: string) {
    if (!canReviewTimesheet(actor)) fail('FORBIDDEN');
    const sheet = await requireTimesheet(this.repository, timesheetId);
    const project = await this.facts.project(sheet.projectId);
    if (!project) fail('PROJECT_NOT_FOUND');
    if (isParticipant(actor, project)) fail('REVIEWER_IS_PARTICIPANT');
    if (sheet.status !== 'submitted') fail('TIMESHEET_NOT_SUBMITTED');
    if (!(await this.repository.lockSheetForEdit(sheet.id)))
      fail(sheet.reservationRequestId ? 'BUDGET_RESERVED' : 'TIMESHEET_NOT_SUBMITTED');
    return sheet;
  }
  protected async result(sheet: Timesheet, entry: TimeEntry) {
    return {
      entry: auditEntryView(entry),
      budgetImpact: budgetImpactView(
        await computeBudgetImpact(this.repository, this.budget, sheet),
      ),
    };
  }
  protected async sheetEntry(sheet: Timesheet, entryId: string) {
    const entry = await this.repository.entry(entryId);
    if (
      !entry ||
      entry.projectId !== sheet.projectId ||
      entry.weekStart !== sheet.weekStart
    )
      fail('TIME_ENTRY_NOT_FOUND');
    return entry;
  }
  protected adjustment(
    actor: Actor,
    kind: EntryAdjustment['kind'],
    before?: TimeEntry,
  ): EntryAdjustment {
    return {
      by: actor.userId,
      at: this.clock.now(),
      kind,
      ...(before ? { before: snapshotOf(before) } : {}),
    };
  }
  protected requireInWeek(sheet: Timesheet, workDate: string) {
    if (workDate < sheet.weekStart || workDate > addDays(sheet.weekStart, 6))
      fail('WORK_DATE_OUTSIDE_WEEK');
  }
}

export class ReviewAddEntryHandler extends ReviewEditHandler {
  constructor(
    repository: TimeTrackingRepository,
    budget: BudgetRepository,
    facts: ProjectFactsPort,
    clock: Clock,
    uow: TransactionRunner,
    private readonly ids: IdGenerator,
  ) {
    super(repository, budget, facts, clock, uow);
  }
  async execute({ actor, timesheetId, input }: ReviewAddEntryCommand) {
    return this.uow.run(async () => {
      const sheet = await this.openSheet(actor, timesheetId);
      this.requireInWeek(sheet, input.workDate);
      const fields = { ...input, projectId: sheet.projectId };
      await validateEntryFields(
        this.repository,
        this.facts,
        this.clock,
        actor.userId,
        fields,
      );
      const now = this.clock.now();
      // O3: the SM owns the row; it stays outside the members' reach.
      const entry = await this.repository.createEntry({
        ...fields,
        id: this.ids.next(),
        userId: actor.userId,
        createdBy: actor.userId,
        billable: input.billable ?? false,
        weekStart: sheet.weekStart,
        createdAt: now,
        updatedAt: now,
        version: 1,
        adjustments: [this.adjustment(actor, 'created')],
      });
      return this.result(sheet, entry);
    });
  }
}

export class ReviewUpdateEntryHandler extends ReviewEditHandler {
  async execute({
    actor,
    timesheetId,
    entryId,
    patch,
  }: ReviewUpdateEntryCommand) {
    return this.uow.run(async () => {
      const sheet = await this.openSheet(actor, timesheetId);
      const old = await this.sheetEntry(sheet, entryId);
      const merged: TimeEntry = { ...old, ...patch };
      this.requireInWeek(sheet, merged.workDate);
      // The daily limit belongs to whoever owns the row, not to the reviewer.
      await validateEntryFields(
        this.repository,
        this.facts,
        this.clock,
        old.userId,
        merged,
        old.id,
      );
      const adjustment = this.adjustment(actor, 'updated', old);
      const next: TimeEntry = {
        ...merged,
        updatedAt: this.clock.now(),
        version: (old.version ?? 1) + 1,
        adjustments: [...(old.adjustments ?? []), adjustment],
      };
      await this.repository.updateEntry(next, old.version ?? 1, adjustment);
      return this.result(sheet, next);
    });
  }
}

export class ReviewDeleteEntryHandler extends ReviewEditHandler {
  async execute({ actor, timesheetId, entryId }: ReviewDeleteEntryCommand) {
    return this.uow.run(async () => {
      const sheet = await this.openSheet(actor, timesheetId);
      const old = await this.sheetEntry(sheet, entryId);
      const now = this.clock.now();
      // Soft delete: the row stays so the trail keeps who removed what.
      const adjustment = this.adjustment(actor, 'deleted', old);
      const next: TimeEntry = {
        ...old,
        updatedAt: now,
        deletedAt: now,
        deletedBy: actor.userId,
        version: (old.version ?? 1) + 1,
        adjustments: [...(old.adjustments ?? []), adjustment],
      };
      delete next.idempotencyKey;
      await this.repository.updateEntry(next, old.version ?? 1, adjustment);
      return this.result(sheet, next);
    });
  }
}
