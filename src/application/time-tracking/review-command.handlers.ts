import { requireActive } from '../../domain/project/project';
import {
  addDays,
  budgetImpact,
  canReviewTimesheet,
  fail,
  belongsToRound,
  type Actor,
  type BudgetImpact,
  TimeEntry,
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
import { reviewEntryView, budgetImpactView } from './time-tracking.views';
import {
  ReviewAddEntryCommand,
  ReviewDeleteEntryCommand,
  ReviewUpdateEntryCommand,
} from './time-tracking.commands';

/** Entries captured for this round, including pending approved deletions. */
export async function roundEntries(
  repository: TimeTrackingRepository,
  sheet: Timesheet,
) {
  const entries = await repository.entries({
    projectId: sheet.projectId,
    from: sheet.weekStart,
    to: addDays(sheet.weekStart, 6),
    includeDeleted: true,
  });
  return entries.filter((entry) => belongsToRound(entry, sheet));
}

export async function roundBreakdown(
  repository: TimeTrackingRepository,
  sheet: Timesheet,
) {
  const entries = await roundEntries(repository, sheet);
  return sheet.roundBreakdown(entries);
}

/** Net budget change for the current round. */
export async function sheetMinutes(
  repository: TimeTrackingRepository,
  sheet: Timesheet,
): Promise<number> {
  const breakdown = await roundBreakdown(repository, sheet);
  return breakdown.unapprovedMinutes + breakdown.approvedDeltaMinutes;
}

export async function computeBudgetImpact(
  repository: TimeTrackingRepository,
  budget: BudgetRepository,
  sheet: Timesheet,
): Promise<BudgetImpact> {
  const snapshot = await budget.snapshot(sheet.projectId);
  if (!snapshot) fail('PROJECT_NOT_FOUND');
  const breakdown = await roundBreakdown(repository, sheet);
  return budgetImpact(
    snapshot,
    sheet.id,
    breakdown.unapprovedMinutes + breakdown.approvedDeltaMinutes,
    breakdown,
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
    requireActive(project);
    sheet.requireReviewer(actor, project);
    if (!(await this.repository.lockSheetForEdit(sheet.id)))
      fail(
        sheet.reservationRequestId
          ? 'BUDGET_RESERVED'
          : 'TIMESHEET_NOT_SUBMITTED',
      );
    return sheet;
  }
  protected async result(sheet: Timesheet, entry: TimeEntry) {
    return {
      entry: reviewEntryView(entry),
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
    sheet.requireEntry(entry);
    return entry;
  }
  protected requireInWeek(sheet: Timesheet, workDate: string) {
    sheet.requireInWeek(workDate);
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
      const entry = await this.repository.createEntry(
        TimeEntry.create({
          ...fields,
          id: this.ids.next(),
          userId: actor.userId,
          createdBy: actor.userId,
          billable: input.billable ?? false,
          weekStart: sheet.weekStart,
          createdAt: now,
          updatedAt: now,
          version: 1,
          approval: null,
          original: null,
          addedBySm: true,
          editedBySm: false,
          pendingChange: false,
        }),
      );
      if (sheet.roundEntryIds) {
        const next = sheet.includeEntry(entry.id);
        await this.repository.saveSheet(next, sheet.version);
        return this.result(next, entry);
      }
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
      const merged = { ...old.toSnapshot(), ...patch };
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
      const next = old.reviseByReviewer(patch, this.clock.now());
      await this.repository.updateEntry(next, old.version ?? 1);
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
      // Soft delete retains the baseline until any approved minutes are refunded.
      const next = old.deleteByReviewer(actor.userId, now);
      await this.repository.updateEntry(next, old.version ?? 1);
      return this.result(sheet, next);
    });
  }
}
