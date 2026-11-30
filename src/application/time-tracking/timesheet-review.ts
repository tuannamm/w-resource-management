import {
  fail,
  transition,
  type Actor,
  type Timesheet,
  type TimesheetStatus,
} from '../../domain/time-tracking/time-tracking';
export function reviewedSheet(
  sheet: Timesheet,
  actor: Actor,
  now: Date,
  status: TimesheetStatus,
  note?: string,
): Timesheet {
  if (sheet.userId === actor.userId) fail('SELF_APPROVAL_FORBIDDEN');
  transition(sheet.status, status);
  const next: Timesheet = {
    ...sheet,
    status,
    reviewedBy: actor.userId,
    reviewedAt: now,
    reviewNote: note,
    updatedAt: now,
    version: sheet.version + 1,
  };
  return next;
}
