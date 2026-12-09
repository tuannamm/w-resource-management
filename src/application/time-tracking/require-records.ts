import {
  fail,
  isReviewedBySm,
  type Actor,
} from '../../domain/time-tracking/time-tracking';
import type { TimeTrackingRepository } from './ports';
/** A member's own entry; SM-added or SM-adjusted rows cannot be touched via member/PM routes. */
export async function requireOwnedEntry(
  repository: TimeTrackingRepository,
  actor: Actor,
  id: string,
) {
  const entry = await repository.entry(id);
  if (!entry || entry.userId !== actor.userId) fail('TIME_ENTRY_NOT_FOUND');
  if (isReviewedBySm(entry)) fail('ENTRY_REVIEWED_BY_SM');
  return entry;
}
export async function requireTimesheet(
  repository: TimeTrackingRepository,
  id: string,
) {
  const sheet = await repository.sheet(id);
  if (!sheet || (sheet.status === 'draft' && sheet.version === 0))
    fail('TIMESHEET_NOT_FOUND');
  return sheet;
}
