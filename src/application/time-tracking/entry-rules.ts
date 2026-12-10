import { requireActive } from '../../domain/project/project';
import {
  canSeeProject,
  fail,
  isParticipant,
  requireUnlocked,
  TimeEntry,
  weekOf,
  type Actor,
} from '../../domain/time-tracking/time-tracking';
import type { Clock, ProjectFactsPort, TimeTrackingRepository } from './ports';

export interface EntryFields {
  projectId: string;
  taskId: string;
  workDate: string;
  durationMinutes: number;
}

/** Members cannot touch a submitted week; approved weeks accept new entries. */
export async function requireWeekUnlocked(
  repository: TimeTrackingRepository,
  projectId: string,
  week: string,
) {
  requireUnlocked((await repository.sheetForWeek(projectId, week))?.status);
}

/**
 * Field rules shared by member entries and SM review entries (BT-D2): a task
 * of the project, whole quarter hours, no future date, and the owner's
 * 24 h/day limit across all projects.
 */
export async function validateEntryFields(
  repository: TimeTrackingRepository,
  facts: ProjectFactsPort,
  clock: Clock,
  ownerId: string,
  input: EntryFields,
  excludeId?: string,
) {
  TimeEntry.requireTaskDuration(input);
  if (!(await facts.taskBelongsTo(input.taskId, input.projectId)))
    fail('TASK_PROJECT_MISMATCH');
  TimeEntry.requireNotFuture(input.workDate, clock.today());
  // Best-effort sum-then-write: concurrent entries can both pass the daily limit (accepted by contract).
  const entries = await repository.entries({
    userId: ownerId,
    from: input.workDate,
    to: input.workDate,
  });
  TimeEntry.requireDailyLimit(entries, input.durationMinutes, excludeId);
}

/** Member-side check: participant of an active project, then the field rules. */
export async function validateMemberEntry(
  repository: TimeTrackingRepository,
  facts: ProjectFactsPort,
  clock: Clock,
  actor: Actor,
  input: EntryFields,
  excludeId?: string,
) {
  const project = await facts.project(input.projectId);
  if (!project) fail('PROJECT_NOT_FOUND');
  if (!isParticipant(actor, project)) {
    if (!canSeeProject(actor, project)) fail('PROJECT_NOT_FOUND');
    fail('FORBIDDEN');
  }
  requireActive(project);
  await validateEntryFields(
    repository,
    facts,
    clock,
    actor.userId,
    input,
    excludeId,
  );
  await requireWeekUnlocked(
    repository,
    input.projectId,
    weekOf(input.workDate),
  );
}
