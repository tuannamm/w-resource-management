import {
  addDays,
  summarize,
  type BudgetImpact,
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
/** Review detail: also shows who changed the row and what it held before. */
export function auditEntryView(entry: TimeEntry) {
  return {
    ...entryView(entry),
    ...(entry.deletedAt
      ? {
          deletedAt: entry.deletedAt.toISOString(),
          ...(entry.deletedBy ? { deletedBy: entry.deletedBy } : {}),
        }
      : {}),
    adjustments: (entry.adjustments ?? []).map((adjustment) => ({
      by: adjustment.by,
      at: adjustment.at.toISOString(),
      kind: adjustment.kind,
      ...(adjustment.before ? { before: adjustment.before } : {}),
    })),
  };
}
export function budgetImpactView(impact: BudgetImpact) {
  return { ...impact };
}
export async function timesheetView(
  repository: TimeTrackingRepository,
  sheet: Timesheet | null,
  projectId: string,
  weekStart: string,
  withEntries: boolean,
) {
  const entries = await repository.entries({
    projectId,
    from: weekStart,
    to: addDays(weekStart, 6),
    includeDeleted: withEntries,
  });
  const live = entries.filter((entry) => !entry.deletedAt);
  const visible =
    sheet && !(sheet.status === 'draft' && sheet.version === 0) ? sheet : null;
  return {
    id: visible?.id ?? null,
    projectId,
    weekStart,
    weekEnd: addDays(weekStart, 6),
    status: visible?.status ?? 'draft',
    ...(visible?.submittedBy ? { submittedBy: visible.submittedBy } : {}),
    ...(visible?.submittedAt
      ? { submittedAt: visible.submittedAt.toISOString() }
      : {}),
    ...(visible?.reviewedBy ? { reviewedBy: visible.reviewedBy } : {}),
    ...(visible?.reviewedAt
      ? { reviewedAt: visible.reviewedAt.toISOString() }
      : {}),
    ...(visible?.reviewNote !== undefined
      ? { reviewNote: visible.reviewNote }
      : {}),
    ...summarize(weekStart, live),
    ...(withEntries ? { entries: entries.map(auditEntryView) } : {}),
    version: visible?.version ?? 0,
  };
}
