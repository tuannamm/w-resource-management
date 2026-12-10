import type { Actor } from '../../domain/actor';
import { Project } from '../../domain/project/project';
import {
  requireMonday,
  TimeEntry,
  weekOf,
} from '../../domain/time-tracking/time-tracking';
import type {
  ProjectReviewFilter,
  ProjectReviewPublisher,
  ProjectReviewRepository,
} from '../ports/project-review.ports';
import type { PageRequest, ProjectRepository } from '../ports/resource.ports';
import type { ListViewProjector } from '../ports/list-views.ports';
import type { TransactionRunner } from '../ports/task-completion.ports';
import {
  checkVersion,
  fail,
  isDuplicate,
  saveProject,
} from '../resource-support';
import { canSeeProject } from '../../domain/project/project-access';
import { projectView } from '../resource-view';
import { projectRow } from '../facts/resource-facts';
import type {
  BudgetRepository,
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from '../time-tracking/ports';
import type { EntryInput, EntryPatch } from '../time-tracking/entry-input';
import { validateEntryFields } from '../time-tracking/entry-rules';
import { reviewEntryView } from '../time-tracking/time-tracking.views';

export function projectReviewFact(project: Project, actor: string) {
  return {
    projectId: project.id,
    projectName: project.name,
    managerId: project.managerId,
    submittedBy: project.submittedBy!,
    reviewRound: project.reviewRound,
    actor,
  };
}
export function projectDelta(entries: readonly TimeEntry[]): number {
  return entries.reduce(
    (sum, entry) =>
      sum +
      (entry.deletedAt ? 0 : entry.durationMinutes) -
      (entry.approval?.approvedMinutes ?? 0),
    0,
  );
}
export async function reviewProject(
  projects: ProjectRepository,
  id: string,
  actor: Actor,
  reviewerOnly = false,
) {
  const project = await projects.find(id);
  const reviewer = actor.permissions.has('approvals:decide');
  // Outsiders get the same answer for a hidden project as for a missing one.
  if (!project || (!reviewer && !canSeeProject(actor, project)))
    return fail('PROJECT_NOT_FOUND', 'Project not found');
  if (!reviewer && (reviewerOnly || actor.userId !== project.managerId))
    fail('FORBIDDEN', 'Project manager or reviewer required');
  return project;
}
export async function projectBudget(
  review: ProjectReviewRepository,
  budget: BudgetRepository,
  project: Project,
) {
  const entries = await review.entries(project.id);
  const snapshot = await budget.snapshot(project.id);
  if (!snapshot) return fail('PROJECT_NOT_FOUND', 'Project not found');
  const pendingSettlementDelta = projectDelta(entries);
  const held = project.reservationRequestId
    ? await budget.reservation(project.reservationRequestId)
    : null;
  // Mirrors reserveBudget: an existing hold and a non-positive delta always
  // pass, even on a project that is already over its budget.
  const allowed =
    (held !== null && held.status !== 'released') ||
    pendingSettlementDelta <= 0 ||
    snapshot.budgetMinutes === null;
  const shortfallMinutes = allowed
    ? 0
    : Math.max(
        0,
        snapshot.consumedMinutes +
          snapshot.reservedMinutes +
          pendingSettlementDelta -
          snapshot.budgetMinutes!,
      );
  return {
    ...snapshot,
    pendingSettlementDelta,
    overBudget: shortfallMinutes > 0,
    shortfallMinutes,
  };
}

export class ProjectSubmissionHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly review: ProjectReviewRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly events: ProjectReviewPublisher,
    private readonly listViews: ListViewProjector,
    private readonly budget: BudgetRepository,
  ) {}
  async readiness(actor: Actor, projectId: string) {
    const project = await reviewProject(this.projects, projectId, actor);
    const reasons = Project.readinessReasons(
      await this.review.readiness(project),
    );
    return {
      projectId,
      status: project.status,
      reviewRound: project.reviewRound,
      ready: project.status === 'active' && reasons.length === 0,
      reasons,
    };
  }
  async submit(actor: Actor, projectId: string) {
    return this.uow.run(async () => {
      const project = await reviewProject(this.projects, projectId, actor);
      const facts = await this.review.readiness(project);
      const now = this.clock.now().toISOString();
      project.submit(actor, facts, now);
      const scopeRevision = await this.projects.nextApprovalRevision(projectId);
      // Reload the revision and lock counters changed by this transaction before the conditional transition.
      const current = await this.projects.find(projectId);
      if (!current) return fail('PROJECT_NOT_FOUND', 'Project not found');
      current.submit(actor, facts, now);
      await saveProject(this.projects, { now: () => now }, current);
      await this.listViews.onProjectStatusChanged(current);
      await this.events.submitted(
        {
          ...projectRow(current),
          ...projectReviewFact(current, actor.userId),
        },
        scopeRevision,
      );
      return projectView(current, actor);
    });
  }
  async reviewEntries(
    actor: Actor,
    projectId: string,
    page: PageRequest,
    filter: ProjectReviewFilter = {},
  ) {
    const project = await reviewProject(this.projects, projectId, actor, true);
    if (filter.weekStart) requireMonday(filter.weekStart);
    const all = await this.review.entries(projectId);
    const entries = await this.review.pageEntries(projectId, page, filter);
    const filteredMinutes = all.reduce(
      (sum, entry) =>
        entry.deletedAt ||
        (filter.userId && entry.userId !== filter.userId) ||
        (filter.taskId && entry.taskId !== filter.taskId) ||
        (filter.weekStart && entry.weekStart !== filter.weekStart)
          ? sum
          : sum + entry.durationMinutes,
      0,
    );
    const totals = (key: 'userId' | 'taskId' | 'weekStart') => {
      const values = new Map<string, number>();
      for (const entry of all)
        if (!entry.deletedAt)
          values.set(
            entry[key],
            (values.get(entry[key]) ?? 0) + entry.durationMinutes,
          );
      return [...values].map(([id, durationMinutes]) => ({
        [key]: id,
        durationMinutes,
      }));
    };
    return {
      project: projectView(project, actor),
      reviewRound: project.reviewRound,
      entries: {
        items: entries.items.map((e) => ({
          ...reviewEntryView(e),
          version: e.version ?? 1,
          weekStart: e.weekStart,
        })),
        pageInfo: entries.pageInfo,
      },
      totals: {
        totalMinutes: all.reduce(
          (n, e) => n + (e.deletedAt ? 0 : e.durationMinutes),
          0,
        ),
        byMember: totals('userId'),
        byTask: totals('taskId'),
        byWeek: totals('weekStart'),
      },
      filteredTotals: { totalMinutes: filteredMinutes },
      budget: await projectBudget(this.review, this.budget, project),
    };
  }
}

export class ProjectReviewEntryHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly review: ProjectReviewRepository,
    private readonly entries: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
    private readonly events: ProjectReviewPublisher,
    private readonly budget: BudgetRepository,
  ) {}
  private async open(actor: Actor, id: string, round: number) {
    const project = await reviewProject(this.projects, id, actor, true);
    project.requireReview(round);
    if (
      project.managerId === actor.userId ||
      project.members.some((m) => m.userId === actor.userId)
    )
      fail(
        'REVIEWER_IS_PARTICIPANT',
        'Project participant cannot review own project',
      );
    if (!(await this.review.lockReview(id, round)))
      fail(
        project.reservationRequestId
          ? 'BUDGET_RESERVED'
          : 'PROJECT_NOT_SUBMITTED',
        'Project review is locked',
      );
    return project;
  }
  private async result(project: Project, entry: TimeEntry) {
    return {
      entry: {
        ...reviewEntryView(entry),
        version: entry.version ?? 1,
        weekStart: entry.weekStart,
      },
      budget: await projectBudget(this.review, this.budget, project),
    };
  }
  async add(
    actor: Actor,
    projectId: string,
    round: number,
    version: number,
    input: Omit<EntryInput, 'projectId'>,
    key?: string,
  ) {
    const attempt = () =>
      this.uow.run(async () => {
        const replay = await this.replayedAdd(actor, projectId, key);
        if (replay) return replay;
        return this.create(actor, projectId, round, version, input, key);
      });
    try {
      return await attempt();
    } catch (error) {
      // A parallel retry with the same key won the unique index; answer with it.
      if (!key || !isDuplicate(error)) throw error;
      return attempt();
    }
  }
  /** A retried add returns the row it already created, whatever happened since. */
  private async replayedAdd(actor: Actor, projectId: string, key?: string) {
    if (!key) return null;
    const project = await reviewProject(this.projects, projectId, actor, true);
    const existing = await this.entries.idempotentEntry(actor.userId, key);
    if (!existing) return null;
    if (existing.projectId !== projectId)
      return fail('IDEMPOTENCY_KEY_USED', 'Idempotency key already used');
    return this.result(project, existing);
  }
  private async create(
    actor: Actor,
    projectId: string,
    round: number,
    version: number,
    input: Omit<EntryInput, 'projectId'>,
    key?: string,
  ) {
    const project = await this.open(actor, projectId, round);
    checkVersion(project.version, version);
    const fields = { ...input, projectId };
    await validateEntryFields(
      this.entries,
      this.facts,
      this.clock,
      actor.userId,
      fields,
    );
    const now = this.clock.now();
    const entry = await this.entries.createEntry(
      TimeEntry.create({
        ...fields,
        id: this.ids.next(),
        userId: actor.userId,
        createdBy: actor.userId,
        ...(key ? { idempotencyKey: key } : {}),
        weekStart: weekOf(input.workDate),
        billable: input.billable ?? false,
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
    await this.events.entryChanged({
      ...projectReviewFact(project, actor.userId),
      entryId: entry.id,
      operation: 'added',
      before: null,
      after: reviewEntryView(entry),
    });
    return this.result(project, entry);
  }
  async change(
    actor: Actor,
    projectId: string,
    round: number,
    entryId: string,
    version: number,
    patch: EntryPatch | null,
  ) {
    return this.uow.run(async () => {
      const project = await this.open(actor, projectId, round);
      const old = await this.entries.entry(entryId);
      if (!old || old.projectId !== projectId)
        return fail('TIME_ENTRY_NOT_FOUND', 'Time entry not found');
      checkVersion(old.version ?? 1, version);
      const merged = { ...old.toSnapshot(), ...patch };
      if (patch)
        await validateEntryFields(
          this.entries,
          this.facts,
          this.clock,
          old.userId,
          merged,
          old.id,
        );
      const now = this.clock.now();
      const revised = patch
        ? old.reviseByReviewer(patch, now)
        : old.deleteByReviewer(actor.userId, now);
      const entry = TimeEntry.reconstitute({
        ...revised.toSnapshot(),
        weekStart: weekOf(merged.workDate),
      });
      await this.entries.updateEntry(entry, version);
      await this.events.entryChanged({
        ...projectReviewFact(project, actor.userId),
        entryId,
        operation: patch ? 'updated' : 'deleted',
        before: reviewEntryView(old),
        after: reviewEntryView(entry),
      });
      return this.result(project, entry);
    });
  }
}
