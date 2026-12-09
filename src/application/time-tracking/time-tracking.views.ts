import {
  addDays,
  belongsToRound,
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
    approval: entry.approval
      ? {
          ...entry.approval,
          approvedAt: entry.approval.approvedAt.toISOString(),
        }
      : null,
    original: entry.original ?? null,
    addedBySm: entry.addedBySm ?? false,
    editedBySm: entry.editedBySm ?? false,
    pendingChange: entry.pendingChange ?? false,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  };
}
/** Review detail includes any soft deletion. */
export function reviewEntryView(entry: TimeEntry) {
  return {
    ...entryView(entry),
    ...(entry.deletedAt
      ? {
          deletedAt: entry.deletedAt.toISOString(),
          ...(entry.deletedBy ? { deletedBy: entry.deletedBy } : {}),
        }
      : {}),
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
  const allEntries = await repository.entries({
    projectId,
    from: weekStart,
    to: addDays(weekStart, 6),
    includeDeleted: withEntries,
  });
  const entries =
    sheet?.status === 'submitted'
      ? allEntries.filter((entry) => belongsToRound(entry, sheet))
      : allEntries;
  const live = entries.filter((entry) => !entry.deletedAt);
  const visible =
    sheet && !(sheet.status === 'draft' && sheet.version === 0) ? sheet : null;
  return {
    id: visible?.id ?? null,
    projectId,
    weekStart,
    weekEnd: addDays(weekStart, 6),
    status: visible?.status ?? 'draft',
    round: visible?.round ?? 0,
    includeApproved: visible?.includeApproved ?? false,
    currentApprovalRequestId: visible?.currentApprovalRequestId ?? null,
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
    ...(withEntries ? { entries: entries.map(reviewEntryView) } : {}),
    version: visible?.version ?? 0,
  };
}
