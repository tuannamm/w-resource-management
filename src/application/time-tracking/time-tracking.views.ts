import {
  addDays,
  summarize,
  type TimeEntry,
  type Timesheet,
} from '../../domain/time-tracking/time-tracking';
import type { TimeTrackingRepository } from './ports';
export function entryView(entry: TimeEntry) {
  return {
    id: entry.id,
    userId: entry.userId,
    projectId: entry.projectId,
    taskId: entry.taskId,
    workDate: entry.workDate,
    durationMinutes: entry.durationMinutes,
    ...(entry.note !== undefined ? { note: entry.note } : {}),
    billable: entry.billable,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  };
}
export async function timesheetView(
  repository: TimeTrackingRepository,
  sheet: Timesheet | null,
  userId: string,
  weekStart: string,
  withEntries: boolean,
) {
  const entries = await repository.entries({
    userId,
    from: weekStart,
    to: addDays(weekStart, 6),
  });
  return {
    id: sheet?.id ?? null,
    userId,
    weekStart,
    weekEnd: addDays(weekStart, 6),
    status: sheet?.status ?? 'draft',
    ...(sheet?.submittedAt
      ? { submittedAt: sheet.submittedAt.toISOString() }
      : {}),
    ...(sheet?.reviewedBy ? { reviewedBy: sheet.reviewedBy } : {}),
    ...(sheet?.reviewedAt
      ? { reviewedAt: sheet.reviewedAt.toISOString() }
      : {}),
    ...(sheet?.reviewNote !== undefined
      ? { reviewNote: sheet.reviewNote }
      : {}),
    ...summarize(weekStart, entries),
    ...(withEntries ? { entries: entries.map(entryView) } : {}),
    version: sheet?.version ?? 0,
  };
}
