import {
  addDays,
  budgetImpact,
  canReviewTimesheet,
  isReviewerAdded,
  requireMonday,
  requireQuarterHours,
  requireRange,
  sumMinutes,
  weekOf,
} from './time-tracking';
import type { Actor, BudgetSnapshot } from './time-tracking';

const invalidDuration = { code: 'INVALID_DURATION' };
const validationError = { code: 'VALIDATION_ERROR' };
const invalidWeek = { code: 'INVALID_WEEK' };

describe('time-tracking edge cases (BT4)', () => {
  describe('requireQuarterHours boundaries', () => {
    it.each([15, 1440, 15.0])('accepts %s minutes', (minutes) =>
      expect(() => requireQuarterHours(minutes)).not.toThrow(),
    );
    it.each([
      0,
      14,
      16,
      1439,
      1441,
      1455,
      -1,
      -15,
      7.5,
      Number.POSITIVE_INFINITY,
    ])('rejects %s minutes', (minutes) =>
      expect(() => requireQuarterHours(minutes)).toThrow(
        expect.objectContaining(invalidDuration),
      ),
    );
  });

  describe('sumMinutes', () => {
    it('returns 0 for an empty list', () => {
      expect(sumMinutes([])).toBe(0);
    });
    it('sums every entry it is given', () => {
      expect(
        sumMinutes([
          { durationMinutes: 15 },
          { durationMinutes: 30 },
          { durationMinutes: 45 },
        ]),
      ).toBe(90);
    });
    it('does not filter soft-deleted entries (no deletedAt awareness)', () => {
      // sumMinutes only sees durationMinutes; filtering deletedAt is the
      // caller's responsibility, so a deleted entry is still counted here.
      const entries = [
        { durationMinutes: 60, deletedAt: new Date() },
        { durationMinutes: 15 },
      ];
      expect(sumMinutes(entries)).toBe(75);
    });
  });

  describe('weekOf / addDays / requireMonday across month and year boundaries', () => {
    it.each([
      ['2026-12-28', '2026-12-28'], // Monday
      ['2026-12-31', '2026-12-28'], // Thursday, same week that spans the year
      ['2027-01-01', '2026-12-28'], // Friday, week started last year
      ['2027-01-03', '2026-12-28'], // Sunday still belongs to the prior Monday
      ['2028-02-28', '2028-02-28'], // Monday
      ['2028-02-29', '2028-02-28'], // leap day (a Tuesday)
    ])('weekOf(%s) is %s', (date, expected) => {
      expect(weekOf(date)).toBe(expected);
    });
    it.each([
      ['2026-12-31', 1, '2027-01-01'],
      ['2027-01-01', -1, '2026-12-31'],
      ['2028-02-28', 1, '2028-02-29'],
      ['2028-02-29', 1, '2028-03-01'],
    ])('addDays(%s, %s) is %s', (date, days, expected) => {
      expect(addDays(date, days)).toBe(expected);
    });
    it('requireMonday accepts Mondays and rejects everything else', () => {
      expect(() => requireMonday('2026-12-28')).not.toThrow();
      expect(() => requireMonday('2028-02-28')).not.toThrow();
      expect(() => requireMonday('2026-12-31')).toThrow(
        expect.objectContaining(invalidWeek),
      );
      expect(() => requireMonday('2027-01-01')).toThrow(
        expect.objectContaining(invalidWeek),
      );
      expect(() => requireMonday('2028-02-29')).toThrow(
        expect.objectContaining(invalidWeek),
      );
    });
  });

  describe('requireRange', () => {
    it('accepts a single day and the 31-day maximum across a year boundary', () => {
      expect(() => requireRange('2026-12-31', '2026-12-31')).not.toThrow();
      expect(() => requireRange('2026-12-15', '2027-01-14')).not.toThrow();
    });
    it('rejects 32 days and reversed ranges', () => {
      expect(() => requireRange('2026-12-15', '2027-01-15')).toThrow(
        expect.objectContaining(validationError),
      );
      expect(() => requireRange('2027-01-01', '2026-12-31')).toThrow(
        expect.objectContaining(validationError),
      );
    });
    it('handles the leap day inside the range', () => {
      expect(() => requireRange('2028-02-01', '2028-03-02')).not.toThrow();
      expect(() => requireRange('2028-02-01', '2028-03-03')).toThrow(
        expect.objectContaining(validationError),
      );
    });
  });

  describe('canReviewTimesheet', () => {
    const actor = (permissions: string[]): Actor => ({
      userId: 'u',
      permissions: new Set(permissions),
    });
    it('allows a reviewer holding approvals:decide', () => {
      expect(canReviewTimesheet(actor(['approvals:decide']))).toBe(true);
    });
    it('denies without approvals:decide, even with other permissions', () => {
      expect(canReviewTimesheet(actor([]))).toBe(false);
      expect(canReviewTimesheet(actor(['timesheets:read-all']))).toBe(false);
      expect(canReviewTimesheet(actor(['projects:manage-all']))).toBe(false);
    });
  });

  describe('isReviewerAdded', () => {
    const at = new Date();
    it('is true when the first adjustment is a creation', () => {
      expect(
        isReviewerAdded({ adjustments: [{ by: 'sm', at, kind: 'created' }] }),
      ).toBe(true);
    });
    it('is false when there are no adjustments', () => {
      expect(isReviewerAdded({ adjustments: [] })).toBe(false);
    });
    it('is false when the first adjustment is an update or a delete', () => {
      expect(
        isReviewerAdded({ adjustments: [{ by: 'sm', at, kind: 'updated' }] }),
      ).toBe(false);
      expect(
        isReviewerAdded({ adjustments: [{ by: 'sm', at, kind: 'deleted' }] }),
      ).toBe(false);
    });
    it('ignores a later creation when the first adjustment is not a creation', () => {
      // Only adjustments[0] is inspected, so a creation at index 1 is missed.
      expect(
        isReviewerAdded({
          adjustments: [
            { by: 'sm', at, kind: 'updated' },
            { by: 'sm', at, kind: 'created' },
          ],
        }),
      ).toBe(false);
    });
  });

  describe('budgetImpact', () => {
    const snapshot = (over: Partial<BudgetSnapshot>): BudgetSnapshot => ({
      projectId: 'p',
      budgetMinutes: 480,
      consumedMinutes: 0,
      reservedMinutes: 0,
      ...over,
    });
    it('reports no shortfall when there is no budget', () => {
      expect(
        budgetImpact(snapshot({ budgetMinutes: null }), 't', 99999),
      ).toMatchObject({
        remainingMinutes: null,
        shortfallMinutes: 0,
        exceedsBudget: false,
      });
    });
    it('flags a request that lands exactly on the budget', () => {
      // used 200 + 100 = 300; 300 + 150 = 450 = budget, no shortfall.
      const used = snapshot({ consumedMinutes: 200, reservedMinutes: 100, budgetMinutes: 450 });
      expect(budgetImpact(used, 't', 150)).toMatchObject({
        remainingMinutes: 150,
        shortfallMinutes: 0,
        exceedsBudget: false,
      });
    });
    it('flags a request 15 minutes over the budget', () => {
      const used = snapshot({ consumedMinutes: 200, reservedMinutes: 100, budgetMinutes: 450 });
      expect(budgetImpact(used, 't', 165)).toMatchObject({
        shortfallMinutes: 15,
        exceedsBudget: true,
      });
    });
    it('counts existing overage when the project is already over budget', () => {
      // used 500 already exceeds the 480 budget before the new request.
      expect(
        budgetImpact(snapshot({ consumedMinutes: 500 }), 't', 15),
      ).toMatchObject({
        remainingMinutes: 0,
        shortfallMinutes: 35,
        exceedsBudget: true,
      });
    });
    it('treats a zero budget as fully consumed by any request', () => {
      expect(budgetImpact(snapshot({ budgetMinutes: 0 }), 't', 15)).toMatchObject(
        {
          remainingMinutes: 0,
          shortfallMinutes: 15,
          exceedsBudget: true,
        },
      );
    });
  });
});