import {
  canSeeProject,
  fail,
  isParticipant,
  requireUnlocked,
  weekOf,
  type Actor,
} from '../../domain/time-tracking/time-tracking';
import type { Clock, ProjectFactsPort, TimeTrackingRepository } from './ports';
import type { EntryInput } from './entry-input';
export async function requireWeekUnlocked(
  repository: TimeTrackingRepository,
  userId: string,
  week: string,
) {
  requireUnlocked((await repository.sheetForWeek(userId, week))?.status);
}
export async function validateEntry(
  repository: TimeTrackingRepository,
  facts: ProjectFactsPort,
  clock: Clock,
  actor: Actor,
  input: EntryInput,
  excludeId?: string,
) {
  const project = await facts.project(input.projectId);
  if (!project) fail('PROJECT_NOT_FOUND');
  if (!isParticipant(actor, project)) {
    if (!canSeeProject(actor, project)) fail('PROJECT_NOT_FOUND');
    fail('FORBIDDEN');
  }
  if (project.status !== 'active') fail('PROJECT_ARCHIVED');
  if (
    input.taskId &&
    !(await facts.taskBelongsTo(input.taskId, input.projectId))
  )
    fail('TASK_PROJECT_MISMATCH');
  if (input.workDate > clock.today()) fail('FUTURE_WORK_DATE');
  await requireWeekUnlocked(repository, actor.userId, weekOf(input.workDate));
  // Best-effort sum-then-write: concurrent entries can both pass the daily limit (accepted by contract).
  const entries = await repository.entries({
    userId: actor.userId,
    from: input.workDate,
    to: input.workDate,
  });
  if (
    entries
      .filter((entry) => entry.id !== excludeId)
      .reduce(
        (sum, entry) => sum + entry.durationMinutes,
        input.durationMinutes,
      ) > 1440
  )
    fail('DAILY_LIMIT_EXCEEDED');
}
