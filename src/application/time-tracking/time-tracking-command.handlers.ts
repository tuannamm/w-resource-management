import {
  addDays,
  canSeeProject,
  fail,
  isParticipant,
  requireMonday,
  requireUnlocked,
  snapshotOf,
  transition,
  weekOf,
  type EntryAdjustment,
  type Timesheet,
  type TimeEntry,
} from '../../domain/time-tracking/time-tracking';
import type {
  ApprovalRevisionPort,
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from './ports';
import type {
  TimesheetSubmittedPublisher,
  TransactionRunner,
} from '../ports/task-completion.ports';
import { requireOwnedEntry } from './require-records';
import { requireWeekUnlocked, validateMemberEntry } from './entry-rules';
import { entryView, timesheetView } from './time-tracking.views';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
} from './time-tracking.commands';
function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}
export class CreateTimeEntryHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
  ) {}
  async execute({ actor, input, key }: CreateTimeEntryCommand) {
    if (key) {
      const existing = await this.repository.idempotentEntry(actor.userId, key);
      if (existing) return entryView(existing);
    }
    try {
      return await this.uow.run(async () => {
        if (key) {
          const existing = await this.repository.idempotentEntry(
            actor.userId,
            key,
          );
          if (existing) return entryView(existing);
        }
        await validateMemberEntry(
          this.repository,
          this.facts,
          this.clock,
          actor,
          input,
        );
        const now = this.clock.now();
        const weekStart = weekOf(input.workDate);
        const created = await this.repository.createEntry({
          ...input,
          id: this.ids.next(),
          userId: actor.userId,
          createdBy: actor.userId,
          billable: input.billable ?? false,
          weekStart,
          ...(key ? { idempotencyKey: key } : {}),
          createdAt: now,
          updatedAt: now,
          version: 1,
        });
        await this.repository.lockWeekForMemberWrite(
          input.projectId,
          weekStart,
          now,
          this.ids.next(),
        );
        return entryView(created);
      });
    } catch (error) {
      if (key && isDuplicateKeyError(error)) {
        const existing = await this.repository.idempotentEntry(
          actor.userId,
          key,
        );
        if (existing) return entryView(existing);
      }
      throw error;
    }
  }
}
export class UpdateTimeEntryHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
  ) {}
  async execute({ actor, id, patch }: UpdateTimeEntryCommand) {
    return this.uow.run(async () => {
      const old = await requireOwnedEntry(this.repository, actor, id);
      await requireWeekUnlocked(this.repository, old.projectId, old.weekStart);
      const merged: TimeEntry = { ...old, ...patch };
      await validateMemberEntry(
        this.repository,
        this.facts,
        this.clock,
        actor,
        merged,
        id,
      );
      const now = this.clock.now();
      const newWeekStart = weekOf(merged.workDate);
      const next: TimeEntry = {
        ...merged,
        weekStart: newWeekStart,
        updatedAt: now,
        version: (old.version ?? 1) + 1,
      };
      await this.repository.updateEntry(next, old.version ?? 1);
      const weeks =
        newWeekStart === old.weekStart
          ? [old.weekStart]
          : [old.weekStart, newWeekStart].sort();
      for (const week of weeks) {
        await this.repository.lockWeekForMemberWrite(
          old.projectId,
          week,
          now,
          this.ids.next(),
        );
      }
      return entryView(next);
    });
  }
}
export class DeleteTimeEntryHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
  ) {}
  async execute({ actor, id }: DeleteTimeEntryCommand) {
    await this.uow.run(async () => {
      const entry = await requireOwnedEntry(this.repository, actor, id);
      await requireWeekUnlocked(
        this.repository,
        entry.projectId,
        entry.weekStart,
      );
      const now = this.clock.now();
      if ((entry.adjustments?.length ?? 0) > 0) {
        const adjustment: EntryAdjustment = {
          by: actor.userId,
          at: now,
          kind: 'deleted',
          before: snapshotOf(entry),
        };
        const next: TimeEntry = {
          ...entry,
          updatedAt: now,
          deletedAt: now,
          deletedBy: actor.userId,
          version: (entry.version ?? 1) + 1,
          adjustments: [...(entry.adjustments ?? []), adjustment],
        };
        delete next.idempotencyKey;
        await this.repository.updateEntry(next, entry.version ?? 1, adjustment);
      } else {
        // Hard delete removes unadjusted entry and its key cleanly.
        await this.repository.deleteEntry(
          id,
          actor.userId,
          entry.version ?? 1,
        );
      }
      await this.repository.lockWeekForMemberWrite(
        entry.projectId,
        entry.weekStart,
        now,
        this.ids.next(),
      );
    });
  }
}
export class SubmitTimesheetHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
    private readonly revisions: ApprovalRevisionPort,
    private readonly events: TimesheetSubmittedPublisher,
  ) {}
  async execute({ actor, projectId, weekStart }: SubmitTimesheetCommand) {
    requireMonday(weekStart);
    return this.uow.run(async () => {
      const project = await this.facts.project(projectId);
      if (!project) fail('PROJECT_NOT_FOUND');
      if (!isParticipant(actor, project) && !canSeeProject(actor, project))
        fail('PROJECT_NOT_FOUND');
      // BT-D3: only the project manager submits; nobody reviews their own project (BT-D9).
      if (actor.userId !== project.managerId) fail('NOT_PROJECT_MANAGER');
      if (project.status !== 'active') fail('PROJECT_ARCHIVED');
      const stored = await this.repository.sheetForWeek(projectId, weekStart);
      requireUnlocked(stored?.status);
      transition(stored?.status ?? 'draft', 'submitted');
      const entries = await this.repository.entries({
        projectId,
        from: weekStart,
        to: addDays(weekStart, 6),
      });
      if (entries.filter((entry) => !entry.deletedAt).length === 0)
        fail('TIMESHEET_EMPTY');
      const now = this.clock.now();
      const sheet: Timesheet = {
        id: stored?.id ?? this.ids.next(),
        projectId,
        weekStart,
        status: 'submitted',
        submittedBy: actor.userId,
        submittedAt: now,
        ...(stored?.decidedRequestIds?.length
          ? { decidedRequestIds: [...stored.decidedRequestIds] }
          : {}),
        createdAt: stored?.createdAt ?? now,
        updatedAt: now,
        version: (stored?.version ?? 0) + 1,
      };
      await this.repository.saveSheet(sheet, stored?.version ?? 0);
      const scopeRevision = await this.revisions.nextApprovalRevision(projectId);
      await this.events.publish(
        {
          timesheetId: sheet.id,
          projectId,
          projectName: project.name,
          weekStart,
          submittedBy: actor.userId,
        },
        scopeRevision,
      );
      return timesheetView(this.repository, sheet, projectId, weekStart, false);
    });
  }
}
