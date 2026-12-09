import {
  canSeeProject,
  fail,
  isParticipant,
  requireQuarterHours,
  requireUnlocked,
  sumMinutes,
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

/** Members cannot touch a week whose project timesheet is submitted or approved. */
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
  if (!input.taskId) fail('TASK_REQUIRED');
  requireQuarterHours(input.durationMinutes);
  if (!(await facts.taskBelongsTo(input.taskId, input.projectId)))
    fail('TASK_PROJECT_MISMATCH');
  if (input.workDate > clock.today()) fail('FUTURE_WORK_DATE');
  // Best-effort sum-then-write: concurrent entries can both pass the daily limit (accepted by contract).
  const entries = await repository.entries({
    userId: ownerId,
    from: input.workDate,
    to: input.workDate,
  });
  const others = entries.filter(
    (entry) => !entry.deletedAt && entry.id !== excludeId,
  );
  if (sumMinutes(others) + input.durationMinutes > 1440)
    fail('DAILY_LIMIT_EXCEEDED');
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
  if (project.status !== 'active') fail('PROJECT_ARCHIVED');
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
