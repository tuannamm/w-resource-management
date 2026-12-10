import { requireActive } from '../../domain/project/project';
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
  Timesheet,
  TimeEntry,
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
        const created = await this.repository.createEntry(
          TimeEntry.create({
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
            approval: null,
            original: snapshotOf(input),
            addedBySm: false,
            editedBySm: false,
            pendingChange: false,
          }),
        );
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
      const candidate = await this.repository.entry(id);
      if (!candidate) fail('TIME_ENTRY_NOT_FOUND');
      const project = await this.facts.project(candidate.projectId);
      if (project) requireActive(project);
      const old = await requireOwnedEntry(this.repository, actor, id);
      await requireWeekUnlocked(this.repository, old.projectId, old.weekStart);
      const merged = { ...old.toSnapshot(), ...patch };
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
      const next = old.reviseByMember(patch, now);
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
    private readonly facts: ProjectFactsPort,
  ) {}
  async execute({ actor, id }: DeleteTimeEntryCommand) {
    await this.uow.run(async () => {
      const candidate = await this.repository.entry(id);
      if (!candidate) fail('TIME_ENTRY_NOT_FOUND');
      const project = await this.facts.project(candidate.projectId);
      if (project) requireActive(project);
      const entry = await requireOwnedEntry(this.repository, actor, id);
      await requireWeekUnlocked(
        this.repository,
        entry.projectId,
        entry.weekStart,
      );
      const now = this.clock.now();
      // Hard delete removes unadjusted entry and its key cleanly.
      await this.repository.deleteEntry(id, actor.userId, entry.version ?? 1);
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
  async execute({
    actor,
    projectId,
    weekStart,
    includeApproved,
  }: SubmitTimesheetCommand) {
    requireMonday(weekStart);
    return this.uow.run(async () => {
      const project = await this.facts.project(projectId);
      if (!project) fail('PROJECT_NOT_FOUND');
      if (!isParticipant(actor, project) && !canSeeProject(actor, project))
        fail('PROJECT_NOT_FOUND');
      // BT-D3: only the project manager submits; nobody reviews their own project (BT-D9).
      if (actor.userId !== project.managerId) fail('NOT_PROJECT_MANAGER');
      requireActive(project);
      const stored = await this.repository.sheetForWeek(projectId, weekStart);
      requireUnlocked(stored?.status);
      transition(stored?.status ?? 'draft', 'submitted');
      const entries = await this.repository.entries({
        projectId,
        from: weekStart,
        to: addDays(weekStart, 6),
        includeDeleted: true,
      });
      const now = this.clock.now();
      const sheet = Timesheet.submit(stored, {
        id: stored?.id ?? this.ids.next(),
        projectId,
        weekStart,
        includeApproved,
        actor,
        project,
        entries,
        now,
      });
      await this.repository.saveSheet(sheet, stored?.version ?? 0);
      const scopeRevision =
        await this.revisions.nextApprovalRevision(projectId);
      await this.events.publish(
        {
          timesheetId: sheet.id,
          projectId,
          projectName: project.name,
          weekStart,
          submittedBy: actor.userId,
          entityVersion: sheet.version,
        },
        scopeRevision,
      );
      return timesheetView(this.repository, sheet, projectId, weekStart, false);
    });
  }
}
