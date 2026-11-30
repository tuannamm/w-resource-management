import { fail, type Actor } from '../../domain/time-tracking/time-tracking';
import type { TimeTrackingRepository } from './ports';
export async function requireOwnedEntry(
  repository: TimeTrackingRepository,
  actor: Actor,
  id: string,
) {
  const entry = await repository.entry(id, actor.userId);
  if (!entry) fail('TIME_ENTRY_NOT_FOUND');
  return entry;
}
export async function requireTimesheet(
  repository: TimeTrackingRepository,
  id: string,
) {
  const sheet = await repository.sheet(id);
  if (!sheet) fail('TIMESHEET_NOT_FOUND');
  return sheet;
}
