import {
  DEFAULT_DUE_SOON_DAYS_BEFORE,
  addCalendarDays,
  calendarDateInTimeZone,
  formatTaskKey,
  isEligibleDueSoonTask,
  resolveDueSoonTargets,
} from './due-soon';

describe('due-soon domain policy', () => {
  describe('calendarDateInTimeZone', () => {
    it.each([
      ['2026-12-14T17:30:00.000Z', 'Asia/Ho_Chi_Minh', '2026-12-15'],
      ['2026-12-14T16:59:59.999Z', 'Asia/Ho_Chi_Minh', '2026-12-14'],
      ['2026-12-15T04:59:59.999Z', 'America/New_York', '2026-12-14'],
      ['2026-12-15T05:00:00.000Z', 'America/New_York', '2026-12-15'],
      ['2026-12-31T17:00:00.000Z', 'Asia/Ho_Chi_Minh', '2027-01-01'],
      ['2026-03-08T08:00:00.000Z', 'America/New_York', '2026-03-08'],
      ['2026-11-01T08:00:00.000Z', 'America/New_York', '2026-11-01'],
    ])(
      'formats %s in %s as %s',
      (isoInstant, timeZone, expected) => {
        expect(calendarDateInTimeZone(new Date(isoInstant), timeZone)).toBe(
          expected,
        );
      },
    );

    it('rejects invalid instants and non-IANA timezones', () => {
      expect(() =>
        calendarDateInTimeZone(new Date('invalid'), 'Asia/Ho_Chi_Minh'),
      ).toThrow();
      for (const badZone of ['', '  ', ' Asia/Ho_Chi_Minh', '+07:00', '-05:00', 'Invalid/Zone']) {
        expect(() =>
          calendarDateInTimeZone(new Date('2026-12-14T00:00:00.000Z'), badZone),
        ).toThrow();
      }
    });
  });

  describe('addCalendarDays and resolveDueSoonTargets', () => {
    it.each([
      [
        '2026-01-30T01:00:00.000Z',
        'UTC',
        [
          { dueDate: '2026-02-02', daysLeft: 3 },
          { dueDate: '2026-02-01', daysLeft: 2 },
          { dueDate: '2026-01-31', daysLeft: 1 },
        ],
      ],
      [
        '2026-02-27T01:00:00.000Z',
        'UTC',
        [
          { dueDate: '2026-03-02', daysLeft: 3 },
          { dueDate: '2026-03-01', daysLeft: 2 },
          { dueDate: '2026-02-28', daysLeft: 1 },
        ],
      ],
      [
        '2028-02-28T01:00:00.000Z',
        'UTC',
        [
          { dueDate: '2028-03-02', daysLeft: 3 },
          { dueDate: '2028-03-01', daysLeft: 2 },
          { dueDate: '2028-02-29', daysLeft: 1 },
        ],
      ],
      [
        '2026-04-29T01:00:00.000Z',
        'UTC',
        [
          { dueDate: '2026-05-02', daysLeft: 3 },
          { dueDate: '2026-05-01', daysLeft: 2 },
          { dueDate: '2026-04-30', daysLeft: 1 },
        ],
      ],
      [
        '2026-12-30T01:00:00.000Z',
        'UTC',
        [
          { dueDate: '2027-01-02', daysLeft: 3 },
          { dueDate: '2027-01-01', daysLeft: 2 },
          { dueDate: '2026-12-31', daysLeft: 1 },
        ],
      ],
      [
        '2026-03-08T08:00:00.000Z',
        'America/New_York',
        [
          { dueDate: '2026-03-11', daysLeft: 3 },
          { dueDate: '2026-03-10', daysLeft: 2 },
          { dueDate: '2026-03-09', daysLeft: 1 },
        ],
      ],
      [
        '2026-11-01T08:00:00.000Z',
        'America/New_York',
        [
          { dueDate: '2026-11-04', daysLeft: 3 },
          { dueDate: '2026-11-03', daysLeft: 2 },
          { dueDate: '2026-11-02', daysLeft: 1 },
        ],
      ],
    ])(
      'computes month/leap/year/DST boundaries for %s in %s',
      (scheduledAt, timezone, expected) => {
        expect(
          resolveDueSoonTargets(scheduledAt, timezone, DEFAULT_DUE_SOON_DAYS_BEFORE),
        ).toEqual(expected);
      },
    );

    it('deduplicates daysBefore preserving order and rejects invalid inputs', () => {
      expect(
        resolveDueSoonTargets('2026-12-14T17:30:00.000Z', 'Asia/Ho_Chi_Minh', [3, 2, 3, 1, 2]),
      ).toEqual([
        { dueDate: '2026-12-18', daysLeft: 3 },
        { dueDate: '2026-12-17', daysLeft: 2 },
        { dueDate: '2026-12-16', daysLeft: 1 },
      ]);
      expect(() =>
        resolveDueSoonTargets('not-a-date', 'Asia/Ho_Chi_Minh'),
      ).toThrow();
      expect(() =>
        resolveDueSoonTargets('2026-12-14T00:00:00.000Z', 'Asia/Ho_Chi_Minh', []),
      ).toThrow();
      expect(() =>
        resolveDueSoonTargets('2026-12-14T00:00:00.000Z', 'Asia/Ho_Chi_Minh', [0]),
      ).toThrow();
      expect(() =>
        resolveDueSoonTargets('2026-12-14T00:00:00.000Z', 'Asia/Ho_Chi_Minh', [-1]),
      ).toThrow();
      expect(() => addCalendarDays('2026-02-29', 1)).toThrow();
      expect(() => addCalendarDays('2026-12-14', 1.5)).toThrow();
    });
  });

  describe('isEligibleDueSoonTask and formatTaskKey', () => {
    it('allows non-done, non-deleted tasks with ISO dueDate in active or submitted projects', () => {
      for (const status of ['todo', 'in_progress', 'in_review']) {
        for (const projectStatus of ['active', 'submitted']) {
          expect(
            isEligibleDueSoonTask(
              { status, deletedAt: null, dueDate: '2026-12-18' },
              { status: projectStatus, deletedAt: null },
            ),
          ).toBe(true);
        }
      }
    });

    it('rejects done or deleted tasks, missing dueDate, and completed/archived/deleted projects', () => {
      expect(
        isEligibleDueSoonTask(
          { status: 'done', deletedAt: null, dueDate: '2026-12-18' },
          { status: 'active', deletedAt: null },
        ),
      ).toBe(false);
      expect(
        isEligibleDueSoonTask(
          { status: 'todo', deletedAt: '2026-12-14T00:00:00.000Z', dueDate: '2026-12-18' },
          { status: 'active', deletedAt: null },
        ),
      ).toBe(false);
      expect(
        isEligibleDueSoonTask(
          { status: 'todo', deletedAt: null, dueDate: null },
          { status: 'active', deletedAt: null },
        ),
      ).toBe(false);
      for (const projectStatus of ['completed', 'archived']) {
        expect(
          isEligibleDueSoonTask(
            { status: 'todo', deletedAt: null, dueDate: '2026-12-18' },
            { status: projectStatus, deletedAt: null },
          ),
        ).toBe(false);
      }
      expect(
        isEligibleDueSoonTask(
          { status: 'todo', deletedAt: null, dueDate: '2026-12-18' },
          { status: 'active', deletedAt: '2026-12-14T00:00:00.000Z' },
        ),
      ).toBe(false);
    });

    it('formats taskKey as KEY-number', () => {
      expect(formatTaskKey('PRJ', 12)).toBe('PRJ-12');
    });
  });
});
