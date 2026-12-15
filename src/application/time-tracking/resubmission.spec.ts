import { BudgetReservation } from '../../domain/time-tracking/time-tracking';
import { ApplyApprovalDecisionHandler } from '../commands/apply-approval-decision.handler';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import {
  FakeApprovalStatus,
  FakeBudget,
  FakeClock,
  FakeFacts,
  FakeIds,
  FakeRepository,
} from './fakes.spec';
import { makeHandlers } from './handler-fixture';
import { ReleaseExpiredReservationsHandler } from './budget.handlers';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
  ReviewUpdateEntryCommand,
  ReviewDeleteEntryCommand,
  ReserveBudgetCommand,
} from './time-tracking.commands';
import {
  GetTimesheetQuery,
  GetBudgetImpactQuery,
} from './time-tracking.queries';

const week = '2026-11-30';
const member = { userId: 'owner', permissions: new Set<string>() };
const pm = { userId: 'pm', permissions: new Set<string>() };
const sm = { userId: 'sm', permissions: new Set(['approvals:decide']) };

describe('approved timesheet resubmission (RS-D1..RS-D6)', () => {
  let repo: FakeRepository;
  let budget: FakeBudget;
  let handlers: ReturnType<typeof makeHandlers>;
  let decisions: ApplyApprovalDecisionHandler;
  let approvalStatus: FakeApprovalStatus;
  const clock = new FakeClock();
  beforeEach(() => {
    repo = new FakeRepository();
    budget = new FakeBudget();
    budget.setProject('project', 300);
    approvalStatus = new FakeApprovalStatus();
    handlers = makeHandlers(
      repo,
      new FakeFacts(),
      clock,
      new FakeIds(),
      budget,
      { approvalStatus },
    );
    decisions = new ApplyApprovalDecisionHandler(
      {} as ProjectRepository,
      {} as TaskRepository,
      { now: () => clock.now().toISOString() },
      { publish: () => undefined },
      repo,
      clock,
      undefined,
      undefined,
      budget,
    );
  });
  const log = (durationMinutes = 60) =>
    handlers.create.execute(
      new CreateTimeEntryCommand(member, {
        projectId: 'project',
        taskId: 'task',
        workDate: week,
        durationMinutes,
      }),
    );
  const submit = (includeApproved = false) =>
    handlers.submit.execute(
      new SubmitTimesheetCommand(pm, 'project', week, includeApproved),
    );
  const decide = (
    id: string,
    requestId: string,
    decision: 'approved' | 'rejected' = 'approved',
  ) =>
    decisions.execute({
      decision,
      requestId,
      subject: { type: 'timesheet', id },
      decidedBy: sm.userId,
      occurredAt: clock.now().toISOString(),
    });
  const reserve = (id: string, requestId: string) =>
    handlers.reserve.execute(
      new ReserveBudgetCommand(requestId, id, sm.userId),
    );
  const impact = (id: string) =>
    handlers.impact.execute(new GetBudgetImpactQuery(sm, id));

  it('logs in an approved week, hides approved entries by default, and only charges new hours', async () => {
    const first = await log();
    const sheet = await submit();
    await reserve(sheet.id!, 'r1');
    await decide(sheet.id!, 'r1');
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(member, first.id, { durationMinutes: 15 }),
      ),
    ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
    await expect(
      handlers.delete.execute(new DeleteTimeEntryCommand(member, first.id)),
    ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
    const fresh = await log(30);
    await submit();
    const review = await handlers.get.execute(
      new GetTimesheetQuery(sm, sheet.id!),
    );
    expect(review.round).toBe(2);
    expect(review.entries!.map((entry) => entry.id)).toEqual([fresh.id]);
    await expect(
      handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheet.id!, first.id, {
          durationMinutes: 90,
        }),
      ),
    ).rejects.toMatchObject({ code: 'ENTRY_OUTSIDE_ROUND' });
    await expect(
      handlers.reviewDelete.execute(
        new ReviewDeleteEntryCommand(sm, sheet.id!, first.id),
      ),
    ).rejects.toMatchObject({ code: 'ENTRY_OUTSIDE_ROUND' });
    expect(await impact(sheet.id!)).toMatchObject({
      deltaMinutes: 30,
      unapprovedMinutes: 30,
      approvedDeltaMinutes: 0,
    });
    await reserve(sheet.id!, 'r2');
    await decide(sheet.id!, 'r2');
    expect(await budget.snapshot('project')).toMatchObject({
      consumedMinutes: 90,
      reservedMinutes: 0,
    });
    expect((await repo.entry(first.id))!.approval!.approvedMinutes).toBe(60);
    expect(await decide(sheet.id!, 'r1')).toBe('ignored');
  });

  it.each([90, 60, 30])(
    'includes approved rows and settles the signed delta for %i current minutes',
    async (minutes) => {
      const entry = await log();
      const sheet = await submit();
      await reserve(sheet.id!, 'r1');
      await decide(sheet.id!, 'r1');
      await submit(true);
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
          durationMinutes: minutes,
        }),
      );
      expect(await impact(sheet.id!)).toMatchObject({
        deltaMinutes: minutes - 60,
        unapprovedMinutes: 0,
        approvedMinutes: 60,
        currentApprovedMinutes: minutes,
        approvedDeltaMinutes: minutes - 60,
      });
      expect(await reserve(sheet.id!, 'r2')).toEqual({ allowed: true });
      expect((await budget.reservation('r2'))?.toSnapshot()).toEqual(
        minutes > 60
          ? expect.objectContaining({ minutes: 30, status: 'held' })
          : expect.objectContaining({ minutes: 0, status: 'guarded' }),
      );
      await expect(
        handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
            durationMinutes: 15,
          }),
        ),
      ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });
      await decide(sheet.id!, 'r2');
      expect(await budget.snapshot('project')).toMatchObject({
        consumedMinutes: minutes,
        reservedMinutes: 0,
      });
      expect(await repo.entry(entry.id)).toMatchObject({
        approval: { approvedMinutes: minutes },
        pendingChange: false,
      });
    },
  );

  it('rejection retains approval, returns new entries, and carries changes without includeApproved', async () => {
    const old = await log();
    const sheet = await submit();
    await decide(sheet.id!, 'r1');
    const fresh = await log(30);
    await submit(true);
    await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sheet.id!, old.id, {
        durationMinutes: 90,
      }),
    );
    await decide(sheet.id!, 'r2', 'rejected');
    expect(await repo.entry(old.id)).toMatchObject({
      approval: { approvedMinutes: 60 },
      pendingChange: true,
    });
    await handlers.update.execute(
      new UpdateTimeEntryCommand(member, fresh.id, { durationMinutes: 15 }),
    );
    await submit();
    expect(await impact(sheet.id!)).toMatchObject({
      deltaMinutes: 45,
      unapprovedMinutes: 15,
      approvedDeltaMinutes: 30,
    });
    await reserve(sheet.id!, 'r3');
    await decide(sheet.id!, 'r3');
    expect(await budget.snapshot('project')).toMatchObject({
      consumedMinutes: 105,
      reservedMinutes: 0,
    });
  });

  it('carries rejected approved deletions and refunds them once, clamping consumption at zero', async () => {
    const old = await log();
    const sheet = await submit();
    await decide(sheet.id!, 'r1');
    await submit(true);
    await handlers.reviewDelete.execute(
      new ReviewDeleteEntryCommand(sm, sheet.id!, old.id),
    );
    await decide(sheet.id!, 'r2', 'rejected');
    expect(repo.entryRows.get(old.id)).toMatchObject({
      approval: { approvedMinutes: 60 },
      pendingChange: true,
      deletedAt: expect.any(Date),
    });
    await submit();
    expect(await impact(sheet.id!)).toMatchObject({ deltaMinutes: -60 });
    budget.snapshots.get('project')!.consumedMinutes = 30;
    await reserve(sheet.id!, 'r3');
    await decide(sheet.id!, 'r3');
    expect(await decide(sheet.id!, 'r3')).toBe('ignored');
    expect(await budget.snapshot('project')).toMatchObject({
      consumedMinutes: 0,
      reservedMinutes: 0,
    });
    expect(repo.entryRows.get(old.id)).toMatchObject({
      approval: { approvedMinutes: 0 },
      pendingChange: false,
    });
    await expect(submit()).rejects.toMatchObject({ code: 'TIMESHEET_EMPTY' });
  });

  it('tracks member edits in original, then freezes the last member log across SM edits and approvals', async () => {
    const entry = await log();
    await handlers.update.execute(
      new UpdateTimeEntryCommand(member, entry.id, {
        durationMinutes: 45,
        taskId: 'other-task',
      }),
    );
    const sheet = await submit();
    await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
        durationMinutes: 90,
      }),
    );
    await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
        durationMinutes: 120,
      }),
    );
    await decide(sheet.id!, 'r1');
    expect(await repo.entry(entry.id)).toMatchObject({
      original: { durationMinutes: 45, taskId: 'other-task', workDate: week },
      editedBySm: true,
    });
    expect((await repo.entry(entry.id))?.toSnapshot()).not.toHaveProperty(
      'adjustments',
    );
  });

  it('applies a nonpositive delta after a released positive hold without creating a negative hold', async () => {
    const entry = await log();
    const sheet = await submit();
    await decide(sheet.id!, 'r1');
    await submit(true);
    await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
        durationMinutes: 90,
      }),
    );
    await reserve(sheet.id!, 'r2');
    await budget.release('r2');
    await repo.clearReservation(sheet.id!, 'r2');
    await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
        durationMinutes: 30,
      }),
    );
    const reserveSpy = jest.spyOn(budget, 'reserve');
    await decide(sheet.id!, 'r2');
    expect(reserveSpy).not.toHaveBeenCalled();
    expect(await budget.snapshot('project')).toMatchObject({
      consumedMinutes: 30,
      reservedMinutes: 0,
    });
  });

  it.each([
    [60, 'not_found'],
    [30, 'not_found'],
    [60, 'rejected'],
    [30, 'rejected'],
    [60, 'changes_requested'],
    [30, 'withdrawn'],
  ] as const)(
    'recovers a %i-minute round guard only on confirmed %s',
    async (minutes, status) => {
      const entry = await log();
      const sheet = await submit();
      await decide(sheet.id!, 'r1');
      await submit(true);
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
          durationMinutes: minutes,
        }),
      );
      await repo.attachApprovalRequest(sheet.id!, 'r2');
      await reserve(sheet.id!, 'r2');
      const guard = (await budget.reservation('r2'))!;
      expect(guard).toMatchObject({
        minutes: 0,
        status: 'guarded',
        createdAt: clock.now(),
        expiresAt: expect.any(Date),
      });
      expect(await handlers.release.execute()).toBe(0);
      budget.expire('r2', new Date('2020-01-01'));
      approvalStatus.statuses.set('r2', 'pending');
      expect(await handlers.release.execute()).toBe(0);
      approvalStatus.failWith = new Error('RPC unavailable');
      expect(await handlers.release.execute()).toBe(0);
      approvalStatus.failWith = undefined;
      await expect(
        handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
            durationMinutes: 45,
          }),
        ),
      ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });
      expect(await reserve(sheet.id!, 'wrong-request')).toMatchObject({
        allowed: false,
      });
      approvalStatus.statuses.set('r2', status);
      expect(await handlers.release.execute()).toBe(1);
      expect(await handlers.release.execute()).toBe(0);
      expect(await budget.reservation('r2')).toMatchObject({
        status: 'released',
        minutes: 0,
      });
      expect(
        (await repo.sheet(sheet.id!))!.reservationRequestId,
      ).toBeUndefined();
      expect((await repo.sheet(sheet.id!))!.currentApprovalRequestId).toBe(
        'r2',
      );
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
          durationMinutes: 45,
        }),
      );
      expect(await budget.snapshot('project')).toMatchObject({
        consumedMinutes: 60,
        reservedMinutes: 0,
      });
    },
  );

  it.each([60, 30])(
    'keeps an approved %i-minute guard until the signed decision applies',
    async (minutes) => {
      const entry = await log();
      const sheet = await submit();
      await decide(sheet.id!, 'r1');
      await submit(true);
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
          durationMinutes: minutes,
        }),
      );
      await reserve(sheet.id!, 'r2');
      budget.expire('r2', new Date('2020-01-01'));
      approvalStatus.statuses.set('r2', 'approved');
      expect(await handlers.release.execute()).toBe(0);
      expect(await budget.reservation('r2')).toMatchObject({
        status: 'guarded',
        minutes: 0,
      });
      expect(await budget.snapshot('project')).toMatchObject({
        consumedMinutes: 60,
        reservedMinutes: 0,
      });
      await decide(sheet.id!, 'r2');
      expect(await decide(sheet.id!, 'r2')).toBe('ignored');
      expect(await budget.snapshot('project')).toMatchObject({
        consumedMinutes: minutes,
        reservedMinutes: 0,
      });
      expect(await budget.reservation('r2')).toMatchObject({
        status: 'committed',
        minutes: minutes - 60,
      });
    },
  );

  it('continues cleanup past kept guards and cannot clear a different request guard', async () => {
    await log();
    const sheet = await submit();
    await decide(sheet.id!, 'r1');
    await submit(true);
    await reserve(sheet.id!, 'r2');
    const guard = budget.expire('r2', new Date('2020-01-01'));
    budget.rows.set(
      'stale-guard',
      BudgetReservation.reconstitute({
        ...guard.toSnapshot(),
        requestId: 'stale-guard',
      }),
    );
    approvalStatus.statuses.set('r2', 'approved');
    approvalStatus.statuses.set('stale-guard', 'not_found');
    const cleanup = new ReleaseExpiredReservationsHandler(
      repo,
      budget,
      clock,
      { run: (fn) => fn() },
      approvalStatus,
      undefined,
      1,
    );
    expect(await cleanup.execute()).toBe(1);
    expect(await budget.reservation('stale-guard')).toMatchObject({
      status: 'released',
    });
    expect(await repo.sheet(sheet.id!)).toMatchObject({
      reservationRequestId: 'r2',
    });
    expect(await budget.reservation('r2')).toMatchObject({ status: 'guarded' });
  });
});
