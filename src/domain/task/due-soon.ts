export const DEFAULT_DUE_SOON_DAYS_BEFORE = [3, 2, 1] as const;

export const ELIGIBLE_DUE_SOON_PROJECT_STATUSES = [
  'active',
  'submitted',
] as const;

const ISO_CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface DueSoonTarget {
  readonly dueDate: string;
  readonly daysLeft: number;
}

export function calendarDateInTimeZone(instant: Date, timeZone: string): string {
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime())) {
    throw new Error('Invalid instant');
  }
  if (
    typeof timeZone !== 'string' ||
    timeZone.length === 0 ||
    timeZone !== timeZone.trim() ||
    /^[+-]/.test(timeZone)
  ) {
    throw new Error('Expected IANA timezone');
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) {
    throw new Error('Unable to resolve calendar date parts');
  }
  return `${year.padStart(4, '0')}-${month}-${day}`;
}

export function addCalendarDays(isoDate: string, days: number): string {
  const match = ISO_CALENDAR_DATE_RE.exec(isoDate);
  if (!match) {
    throw new Error('Expected YYYY-MM-DD calendar date');
  }
  if (!Number.isSafeInteger(days)) {
    throw new Error('Expected safe integer days offset');
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const baseUtc = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(baseUtc.getTime()) ||
    baseUtc.toISOString().slice(0, 10) !== isoDate
  ) {
    throw new Error('Invalid calendar date');
  }
  return new Date(Date.UTC(year, month - 1, day + days))
    .toISOString()
    .slice(0, 10);
}

export function resolveDueSoonTargets(
  scheduledAt: string,
  timeZone: string,
  daysBefore: readonly number[] = DEFAULT_DUE_SOON_DAYS_BEFORE,
): readonly DueSoonTarget[] {
  if (typeof scheduledAt !== 'string' || scheduledAt.trim().length === 0) {
    throw new Error('Invalid scheduledAt');
  }
  const instant = new Date(scheduledAt);
  if (Number.isNaN(instant.getTime())) {
    throw new Error('Invalid scheduledAt');
  }
  const today = calendarDateInTimeZone(instant, timeZone);
  if (daysBefore.length === 0) {
    throw new Error('daysBefore must be non-empty');
  }
  const seen = new Set<number>();
  const targets: DueSoonTarget[] = [];
  for (const daysLeft of daysBefore) {
    if (!Number.isSafeInteger(daysLeft) || daysLeft < 1) {
      throw new Error('daysBefore entries must be positive integers');
    }
    if (seen.has(daysLeft)) continue;
    seen.add(daysLeft);
    targets.push({
      dueDate: addCalendarDays(today, daysLeft),
      daysLeft,
    });
  }
  return targets;
}

export function isEligibleDueSoonTask(
  task: {
    readonly status: string;
    readonly deletedAt: string | null;
    readonly dueDate?: string | null;
  },
  project: {
    readonly status: string;
    readonly deletedAt: string | null;
  },
): boolean {
  if (task.deletedAt !== null) return false;
  if (task.status === 'done') return false;
  if (
    typeof task.dueDate !== 'string' ||
    !ISO_CALENDAR_DATE_RE.test(task.dueDate)
  ) {
    return false;
  }
  if (project.deletedAt !== null) return false;
  return (
    project.status === 'active' || project.status === 'submitted'
  );
}

export function formatTaskKey(projectKey: string, taskNumber: number): string {
  return `${projectKey}-${taskNumber}`;
}
