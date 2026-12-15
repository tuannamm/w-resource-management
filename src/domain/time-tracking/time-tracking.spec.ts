import { Project } from '../project/project';
import {
  budgetImpact,
  isReviewerAdded,
  requireQuarterHours,
  sumMinutes,
  addDays,
  canReadProjectEntries,
  canSeeProject,
  requireMonday,
  requireRange,
  requireUnlocked,
  summarize,
  transition,
  weekOf,
  fail,
} from './time-tracking';
describe('calendar and timesheet domain', () => {
  it.each([
    ['2026-01-01', '2025-12-29'],
    ['2026-03-01', '2026-02-23'],
    ['2024-03-03', '2024-02-26'],
    ['2026-11-30', '2026-11-30'],
    ['2026-12-06', '2026-11-30'],
  ])('Monday for %s is %s', (date, expected) =>
    expect(weekOf(date)).toBe(expected),
  );
  it('counts both ends of the date range', () => {
    expect(() => requireRange('2026-01-01', '2026-01-31')).not.toThrow();
    expect(() => requireRange('2026-01-01', '2026-02-01')).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
    expect(() => requireRange('2026-01-02', '2026-01-01')).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  });
  it('requires Monday', () => {
    expect(() => requireMonday('2026-12-01')).toThrow(
      expect.objectContaining({ code: 'INVALID_WEEK' }),
    );
    expect(() => requireMonday('2026-11-30')).not.toThrow();
  });
  it('always includes all seven days', () => {
    expect(summarize('2026-11-30', [])).toEqual({
      totalMinutes: 0,
      dailyMinutes: {
        '2026-11-30': 0,
        '2026-12-01': 0,
        '2026-12-02': 0,
        '2026-12-03': 0,
        '2026-12-04': 0,
        '2026-12-05': 0,
        '2026-12-06': 0,
      },
    });
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
  });
  it.each(['draft', 'submitted', 'approved', 'rejected'] as const)(
    'checks every transition out of %s',
    (from) => {
      const allowed = {
        draft: ['submitted'],
        submitted: ['approved', 'rejected', 'draft'],
        approved: ['submitted'],
        rejected: ['submitted'],
      };
      for (const to of [
        'draft',
        'submitted',
        'approved',
        'rejected',
      ] as const) {
        if ((allowed[from] as string[]).includes(to))
          expect(() => transition(from, to)).not.toThrow();
        else
          expect(() => transition(from, to)).toThrow(
            expect.objectContaining({ code: 'INVALID_TRANSITION' }),
          );
      }
    },
  );
  it.each(['submitted'] as const)('locks %s', (status) =>
    expect(() => requireUnlocked(status)).toThrow(
      expect.objectContaining({ code: 'TIMESHEET_LOCKED' }),
    ),
  );
  it.each([undefined, 'draft', 'rejected'] as const)(
    'allows writes in %s',
    (status) => expect(() => requireUnlocked(status)).not.toThrow(),
  );
  const project = Project.reconstitute({
    id: 'p',
    status: 'active' as const,
    managerId: 'pm',
    members: [{ userId: 'member' }],
  });
  it.each(['projects:read-all', 'projects:manage-all'])(
    '%s sees projects and project time entries',
    (permission) => {
      const actor = { userId: 'outside', permissions: new Set([permission]) };
      expect(canSeeProject(actor, project)).toBe(true);
      expect(canReadProjectEntries(project, actor)).toBe(true);
    },
  );
  it('plain member sees project but not all its entries', () => {
    const actor = { userId: 'member', permissions: new Set<string>() };
    expect(canSeeProject(actor, project)).toBe(true);
    expect(canReadProjectEntries(project, actor)).toBe(false);
  });
});

it.each([
  ['PROJECT_NOT_FOUND', 'Project not found'],
  ['TIME_ENTRY_NOT_FOUND', 'Time entry not found'],
  ['TIMESHEET_NOT_FOUND', 'Timesheet not found'],
  ['PROJECT_ARCHIVED', 'Archived projects cannot accept time entry changes'],
  ['INVALID_TRANSITION', 'This timesheet status transition is not allowed'],
  [
    'DAILY_LIMIT_EXCEEDED',
    'Total time for this day cannot exceed 1440 minutes',
  ],
  ['TIMESHEET_LOCKED', 'Timesheet of this week is submitted'],
  [
    'CONCURRENT_UPDATE',
    'Timesheet was changed by another request; reload and try again',
  ],
  [
    'VALIDATION_ERROR',
    'Date range must be ordered and include at most 31 days',
  ],
  [
    'TASK_PROJECT_MISMATCH',
    'Task does not belong to this project or has been deleted',
  ],
  ['INVALID_WEEK', 'Week start must be a Monday'],
  ['FUTURE_WORK_DATE', 'Work date cannot be after today'],
  ['FORBIDDEN', 'You are not allowed to perform this action'],
])('explains %s in plain English', (code, message) => {
  expect(() => fail(code as Parameters<typeof fail>[0])).toThrow(
    expect.objectContaining({ code, message }),
  );
});

describe('quarter hours and budget impact (BT-D2, BT-D8)', () => {
  it.each([15, 30, 45, 60, 1440])('accepts %s minutes', (minutes) =>
    expect(() => requireQuarterHours(minutes)).not.toThrow(),
  );
  it.each([0, -15, 1, 14, 16, 7.5, 1455, 1455.0001, Number.NaN])(
    'rejects %s minutes',
    (minutes) =>
      expect(() => requireQuarterHours(minutes)).toThrow(
        expect.objectContaining({ code: 'INVALID_DURATION' }),
      ),
  );
  it('computes shortfall against consumed + reserved, none without budget', () => {
    const base = {
      projectId: 'p',
      consumedMinutes: 300,
      reservedMinutes: 60,
    };
    expect(
      budgetImpact({ ...base, budgetMinutes: 480 }, 't', 120),
    ).toMatchObject({
      remainingMinutes: 120,
      shortfallMinutes: 0,
      exceedsBudget: false,
    });
    expect(
      budgetImpact({ ...base, budgetMinutes: 480 }, 't', 135),
    ).toMatchObject({ shortfallMinutes: 15, exceedsBudget: true });
    expect(
      budgetImpact({ ...base, budgetMinutes: null }, 't', 99999),
    ).toMatchObject({
      remainingMinutes: null,
      shortfallMinutes: 0,
      exceedsBudget: false,
    });
  });
  it('detects reviewer-added entries and sums minutes', () => {
    expect(isReviewerAdded({ addedBySm: true })).toBe(true);
    expect(isReviewerAdded({})).toBe(false);
    expect(sumMinutes([{ durationMinutes: 15 }, { durationMinutes: 30 }])).toBe(
      45,
    );
  });
});
