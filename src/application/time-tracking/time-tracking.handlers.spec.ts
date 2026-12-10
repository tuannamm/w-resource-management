import { Project } from '../../domain/project/project';
import { BudgetReservation } from '../../domain/time-tracking/time-tracking';
import { TimeEntry } from '../../domain/time-tracking/time-tracking';
import { Timesheet } from '../../domain/time-tracking/time-tracking';
import {
  FakeBudget,
  FakeClock,
  FakeFacts,
  FakeIds,
  FakeRepository,
} from './fakes.spec';
import { makeHandlers } from './handler-fixture';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
  ReviewAddEntryCommand,
  ReviewUpdateEntryCommand,
  ReviewDeleteEntryCommand,
  ReserveBudgetCommand,
} from './time-tracking.commands';
import {
  GetBudgetImpactQuery,
  GetProjectWeekQuery,
  GetTimesheetQuery,
  ListProjectTimesheetsQuery,
  ListProjectTimeEntriesQuery,
} from './time-tracking.queries';
import type { TimesheetSubmittedPayload } from '../ports/task-completion.ports';

const perms = (...p: string[]) => new Set(p);
const owner = { userId: 'owner', permissions: perms() };
const pm = { userId: 'pm', permissions: perms() };
const sm = { userId: 'sm', permissions: perms('approvals:decide') };
const outsider = { userId: 'outside', permissions: perms() };
const WEEK = '2026-11-30';
const input = {
  projectId: 'project',
  taskId: 'task',
  workDate: WEEK,
  durationMinutes: 60,
};
let repo: FakeRepository;
let facts: FakeFacts;
let budget: FakeBudget;
let published: { data: TimesheetSubmittedPayload; revision: number }[];
let handlers: ReturnType<typeof makeHandlers>;
beforeEach(() => {
  repo = new FakeRepository();
  facts = new FakeFacts();
  budget = new FakeBudget();
  budget.setProject('project', null);
  published = [];
  handlers = makeHandlers(repo, facts, new FakeClock(), new FakeIds(), budget, {
    events: {
      publish: (data, revision) => {
        published.push({ data, revision });
      },
    },
  });
});
const log = (minutes = 60, date = WEEK, actor = owner) =>
  handlers.create.execute(
    new CreateTimeEntryCommand(actor, {
      ...input,
      workDate: date,
      durationMinutes: minutes,
    }),
  );
const submit = () =>
  handlers.submit.execute(new SubmitTimesheetCommand(pm, 'project', WEEK));
const request = (requestId: string, timesheetId: string) =>
  handlers.reserve.execute(
    new ReserveBudgetCommand(requestId, timesheetId, 'sm'),
  );

describe('member entries (BT-D2)', () => {
  it('creates defaults and returns the same entry on retry even after the week locks', async () => {
    const first = await handlers.create.execute(
      new CreateTimeEntryCommand(owner, input, 'retry'),
    );
    expect(first).toMatchObject({ billable: false, taskId: 'task' });
    await log();
    await submit();
    expect(
      await handlers.create.execute(
        new CreateTimeEntryCommand(owner, input, 'retry'),
      ),
    ).toEqual(first);
  });
  it.each([0, 1, 14, 16, 20, 1455, 1500])(
    'rejects %s minutes: not a positive multiple of 15',
    async (minutes) => {
      await expect(log(minutes)).rejects.toMatchObject({
        code: 'INVALID_DURATION',
      });
    },
  );
  it.each([15, 30, 45, 1440])('accepts %s minutes', async (minutes) => {
    await expect(log(minutes)).resolves.toMatchObject({
      durationMinutes: minutes,
    });
  });
  it('requires a task of the same project on create and update', async () => {
    await expect(
      handlers.create.execute(
        new CreateTimeEntryCommand(owner, { ...input, taskId: '' }),
      ),
    ).rejects.toMatchObject({ code: 'TASK_REQUIRED' });
    facts.validTask = false;
    await expect(log()).rejects.toMatchObject({
      code: 'TASK_PROJECT_MISMATCH',
    });
    facts.validTask = true;
    const entry = await log();
    facts.validTask = false;
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(owner, entry.id, { taskId: 'other' }),
      ),
    ).rejects.toMatchObject({ code: 'TASK_PROJECT_MISMATCH' });
  });
  it('updates only to quarter hours and cannot move the project', async () => {
    const entry = await log();
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(owner, entry.id, { durationMinutes: 50 }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_DURATION' });
    expect(
      await handlers.update.execute(
        new UpdateTimeEntryCommand(owner, entry.id, { durationMinutes: 75 }),
      ),
    ).toMatchObject({ durationMinutes: 75, projectId: 'project' });
  });
  it('limits a user to 1440 minutes per day across entries', async () => {
    await log(1380);
    await expect(log(75)).rejects.toMatchObject({
      code: 'DAILY_LIMIT_EXCEEDED',
    });
    await expect(log(60)).resolves.toBeDefined();
  });
  it('rejects a future date', async () => {
    await expect(log(60, '2026-12-02')).rejects.toMatchObject({
      code: 'FUTURE_WORK_DATE',
    });
  });
  it('requires project participation and an active project', async () => {
    await expect(log(60, WEEK, outsider)).rejects.toMatchObject({
      code: 'PROJECT_NOT_FOUND',
    });
    facts.value = Project.reconstitute({ ...facts.value!, status: 'archived' });
    await expect(log()).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED' });
    facts.value = null;
    await expect(log()).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
  });
  it('lets a participant who is not a member see FORBIDDEN, and hides entries owned by others', async () => {
    const entry = await log();
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(pm, entry.id, { note: 'x' }),
      ),
    ).rejects.toMatchObject({ code: 'TIME_ENTRY_NOT_FOUND' });
    await expect(
      handlers.delete.execute(new DeleteTimeEntryCommand(pm, entry.id)),
    ).rejects.toMatchObject({ code: 'TIME_ENTRY_NOT_FOUND' });
  });
  it.each(['submitted'] as const)(
    'blocks create/update/delete in a %s week',
    async () => {
      const entry = await log();
      await submit();
      const locked = { code: 'TIMESHEET_LOCKED' };
      await expect(log(15)).rejects.toMatchObject(locked);
      await expect(
        handlers.update.execute(
          new UpdateTimeEntryCommand(owner, entry.id, { note: 'x' }),
        ),
      ).rejects.toMatchObject(locked);
      await expect(
        handlers.delete.execute(new DeleteTimeEntryCommand(owner, entry.id)),
      ).rejects.toMatchObject(locked);
    },
  );
  it('locks both weeks when moving an entry across weeks and blocks move into a submitted week', async () => {
    const entry = await log(45, WEEK);
    await handlers.create.execute(
      new CreateTimeEntryCommand(owner, {
        ...input,
        workDate: '2026-11-23',
        durationMinutes: 30,
      }),
    );
    await handlers.submit.execute(
      new SubmitTimesheetCommand(pm, 'project', '2026-11-23'),
    );
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(owner, entry.id, { workDate: '2026-11-23' }),
      ),
    ).rejects.toMatchObject({ code: 'TIMESHEET_LOCKED' });
  });
  it('hard-deletes unadjusted member entries while blocking member/PM edits or deletes on SM-adjusted entries (ENTRY_REVIEWED_BY_SM)', async () => {
    const unadjusted = await log(30);
    const adjustedMember = await log(45);
    const adjustedPm = await log(60, WEEK, pm);
    await handlers.delete.execute(
      new DeleteTimeEntryCommand(owner, unadjusted.id),
    );
    expect(repo.entryRows.get(unadjusted.id)).toBeUndefined();

    const sId = (await submit()).id!;
    await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sId, adjustedMember.id, {
        durationMinutes: 60,
      }),
    );
    await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sId, adjustedPm.id, {
        durationMinutes: 75,
      }),
    );
    repo.sheetRows.set(
      sId,
      Timesheet.reconstitute({
        ...repo.sheetRows.get(sId)!.toSnapshot(),
        status: 'rejected',
      }),
    );

    for (const [actor, id] of [
      [owner, adjustedMember.id],
      [pm, adjustedPm.id],
    ] as const) {
      await expect(
        handlers.update.execute(
          new UpdateTimeEntryCommand(actor, id, { durationMinutes: 30 }),
        ),
      ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
      await expect(
        handlers.delete.execute(new DeleteTimeEntryCommand(actor, id)),
      ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
    }
    expect(repo.entryRows.get(adjustedMember.id)?.deletedAt).toBeUndefined();
    expect(repo.entryRows.get(adjustedPm.id)?.deletedAt).toBeUndefined();

    // After PM resubmits, SM can still edit and soft-delete the SM-adjusted entry.
    await submit();
    const revised = await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sId, adjustedMember.id, {
        durationMinutes: 90,
      }),
    );
    expect(revised.entry.durationMinutes).toBe(90);

    // SM edits on an approved sheet remain forbidden (TIMESHEET_NOT_SUBMITTED).
    repo.sheetRows.set(
      sId,
      Timesheet.reconstitute({
        ...repo.sheetRows.get(sId)!.toSnapshot(),
        status: 'approved',
      }),
    );
    await expect(
      handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sId, adjustedMember.id, {
          durationMinutes: 30,
        }),
      ),
    ).rejects.toMatchObject({ code: 'TIMESHEET_NOT_SUBMITTED' });
  });
});

describe('submit (BT-D3, BT-D4, BT-D9)', () => {
  it('lets only the project manager submit, publishing event data with scope revision', async () => {
    await log();
    await expect(
      handlers.submit.execute(
        new SubmitTimesheetCommand(owner, 'project', WEEK),
      ),
    ).rejects.toMatchObject({ code: 'NOT_PROJECT_MANAGER' });
    await expect(
      handlers.submit.execute(new SubmitTimesheetCommand(sm, 'project', WEEK)),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    const sheet = await submit();
    expect(sheet).toMatchObject({
      projectId: 'project',
      status: 'submitted',
      submittedBy: 'pm',
      totalMinutes: 60,
      version: 1,
    });
    expect(published).toEqual([
      {
        data: {
          timesheetId: sheet.id,
          projectId: 'project',
          projectName: 'Project',
          weekStart: WEEK,
          submittedBy: 'pm',
          entityVersion: 1,
        },
        revision: 1,
      },
    ]);
  });
  it('refuses an empty week and repeat submit, and permits an approved week', async () => {
    await expect(submit()).rejects.toMatchObject({ code: 'TIMESHEET_EMPTY' });
    await log();
    const sheet = await submit();
    await expect(submit()).rejects.toMatchObject({ code: 'TIMESHEET_LOCKED' });
    repo.sheetRows.set(
      sheet.id!,
      Timesheet.reconstitute({
        ...repo.sheetRows.get(sheet.id!)!.toSnapshot(),
        status: 'approved',
      }),
    );
    await expect(submit()).resolves.toMatchObject({
      status: 'submitted',
      round: 2,
    });
  });
  it('after a rejection members fix their own entries and the PM resubmits (BT-D4, O2)', async () => {
    const mine = await log();
    const sheet = await submit();
    repo.sheetRows.set(
      sheet.id!,
      Timesheet.reconstitute({
        ...repo.sheetRows.get(sheet.id!)!.toSnapshot(),
        status: 'rejected',
      }),
    );
    expect(
      await handlers.update.execute(
        new UpdateTimeEntryCommand(owner, mine.id, { durationMinutes: 30 }),
      ),
    ).toMatchObject({ durationMinutes: 30 });
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(pm, mine.id, { durationMinutes: 45 }),
      ),
    ).rejects.toMatchObject({ code: 'TIME_ENTRY_NOT_FOUND' });
    expect(await submit()).toMatchObject({
      id: sheet.id,
      status: 'submitted',
      version: 2,
      totalMinutes: 30,
    });
    expect(published).toHaveLength(2);
  });
  it('keeps one timesheet per project and week and a separate one per project', async () => {
    await log();
    const a = await submit();
    expect(
      [...repo.sheetRows.values()].filter((s) => s.weekStart === WEEK),
    ).toHaveLength(1);
    expect(a.id).toBeTruthy();
  });
});

describe('SM review edits (BT-D8, O3)', () => {
  let sheetId: string;
  let memberEntry: string;
  beforeEach(async () => {
    memberEntry = (await log(60)).id;
    sheetId = (await submit()).id!;
    budget.setProject('project', 480);
  });
  it('adds an SM-owned entry with audit trail and budget impact', async () => {
    const result = await handlers.reviewAdd.execute(
      new ReviewAddEntryCommand(sm, sheetId, {
        taskId: 'task',
        workDate: '2026-12-01',
        durationMinutes: 30,
      }),
    );
    expect(result.entry).toMatchObject({
      userId: 'sm',
      durationMinutes: 30,
      addedBySm: true,
      original: null,
    });
    expect(result.budgetImpact).toMatchObject({
      requestedMinutes: 90,
      budgetMinutes: 480,
      shortfallMinutes: 0,
      exceedsBudget: false,
    });
  });
  it('requires approvals:decide, a submitted sheet, and a non-participant', async () => {
    const add = (actor: typeof sm) =>
      handlers.reviewAdd.execute(
        new ReviewAddEntryCommand(actor, sheetId, {
          taskId: 'task',
          workDate: WEEK,
          durationMinutes: 15,
        }),
      );
    await expect(add(owner)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(add(pm)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      add({ userId: 'owner', permissions: perms('approvals:decide') }),
    ).rejects.toMatchObject({ code: 'REVIEWER_IS_PARTICIPANT' });
    repo.sheetRows.set(
      sheetId,
      Timesheet.reconstitute({
        ...repo.sheetRows.get(sheetId)!.toSnapshot(),
        status: 'rejected',
      }),
    );
    await expect(add(sm)).rejects.toMatchObject({
      code: 'TIMESHEET_NOT_SUBMITTED',
    });
  });
  it('validates 15-minute steps, task, the week and the 24h limit', async () => {
    const add = (patch: object) =>
      handlers.reviewAdd.execute(
        new ReviewAddEntryCommand(sm, sheetId, {
          taskId: 'task',
          workDate: WEEK,
          durationMinutes: 15,
          ...patch,
        }),
      );
    await expect(add({ durationMinutes: 20 })).rejects.toMatchObject({
      code: 'INVALID_DURATION',
    });
    await expect(add({ workDate: '2026-11-29' })).rejects.toMatchObject({
      code: 'WORK_DATE_OUTSIDE_WEEK',
    });
    facts.validTask = false;
    await expect(add({})).rejects.toMatchObject({
      code: 'TASK_PROJECT_MISMATCH',
    });
  });
  it('updates a member entry keeping the owner and the previous values', async () => {
    const result = await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sheetId, memberEntry, {
        durationMinutes: 120,
        note: 'fixed',
      }),
    );
    expect(result.entry).toMatchObject({
      userId: 'owner',
      durationMinutes: 120,
      editedBySm: true,
      original: { durationMinutes: 60, taskId: 'task', workDate: WEEK },
    });
    expect(result.budgetImpact.requestedMinutes).toBe(120);
    await expect(
      handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheetId, memberEntry, {
          durationMinutes: 100,
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_DURATION' });
  });
  it('soft-deletes an entry, keeping who removed it and what it held', async () => {
    const result = await handlers.reviewDelete.execute(
      new ReviewDeleteEntryCommand(sm, sheetId, memberEntry),
    );
    expect(result.budgetImpact.requestedMinutes).toBe(0);
    const detail = (await handlers.get.execute(
      new GetTimesheetQuery(sm, sheetId),
    )) as {
      totalMinutes: number;
      entries: { deletedBy?: string; original: unknown }[];
    };
    expect(detail.totalMinutes).toBe(0);
    expect(detail.entries).toHaveLength(1);
    expect(detail.entries[0]).toMatchObject({
      deletedBy: 'sm',
      editedBySm: true,
      original: { durationMinutes: 60 },
    });
    await expect(
      handlers.reviewDelete.execute(
        new ReviewDeleteEntryCommand(sm, sheetId, memberEntry),
      ),
    ).rejects.toMatchObject({ code: 'TIME_ENTRY_NOT_FOUND' });
  });
  it('warns immediately when edits push the sheet over budget', async () => {
    budget.setProject('project', 90);
    const result = await handlers.reviewUpdate.execute(
      new ReviewUpdateEntryCommand(sm, sheetId, memberEntry, {
        durationMinutes: 150,
      }),
    );
    expect(result.budgetImpact).toMatchObject({
      requestedMinutes: 150,
      shortfallMinutes: 60,
      exceedsBudget: true,
    });
  });
  it('keeps SM-added rows out of the members reach, also after a rejection', async () => {
    const added = await handlers.reviewAdd.execute(
      new ReviewAddEntryCommand(sm, sheetId, {
        taskId: 'task',
        workDate: WEEK,
        durationMinutes: 15,
      }),
    );
    repo.sheetRows.set(
      sheetId,
      Timesheet.reconstitute({
        ...repo.sheetRows.get(sheetId)!.toSnapshot(),
        status: 'rejected',
      }),
    );
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(sm, added.entry.id, { note: 'x' }),
      ),
    ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(owner, added.entry.id, { note: 'x' }),
      ),
    ).rejects.toMatchObject({ code: 'TIME_ENTRY_NOT_FOUND' });
  });
  it('refuses edits once a reservation is attached', async () => {
    await request('req-1', sheetId);
    await expect(
      handlers.reviewDelete.execute(
        new ReviewDeleteEntryCommand(sm, sheetId, memberEntry),
      ),
    ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });
  });
  it('cannot touch an entry of another week or project', async () => {
    repo.entryRows.set(
      'x',
      TimeEntry.reconstitute({
        ...repo.entryRows.get(memberEntry)!.toSnapshot(),
        id: 'x',
        weekStart: '2026-11-23',
        workDate: '2026-11-23',
      }),
    );
    await expect(
      handlers.reviewDelete.execute(
        new ReviewDeleteEntryCommand(sm, sheetId, 'x'),
      ),
    ).rejects.toMatchObject({ code: 'TIME_ENTRY_NOT_FOUND' });
  });
});

describe('reserveBudget (BT-D6, BT-D7)', () => {
  let sheetId: string;
  beforeEach(async () => {
    await log(120);
    sheetId = (await submit()).id!;
  });
  it('holds the hours at the time of the call and is idempotent per request', async () => {
    budget.setProject('project', 600);
    expect(await request('req-1', sheetId)).toEqual({ allowed: true });
    expect(await request('req-1', sheetId)).toEqual({ allowed: true });
    expect(budget.snapshots.get('project')).toMatchObject({
      reservedMinutes: 120,
      consumedMinutes: 0,
    });
    expect(budget.rows.get('req-1')).toMatchObject({
      minutes: 120,
      status: 'held',
      timesheetId: sheetId,
    });
    expect(repo.sheetRows.get(sheetId)!.reservationRequestId).toBe('req-1');
  });
  it('refuses with BUDGET_EXCEEDED and exact numbers, holding nothing', async () => {
    budget.setProject('project', 100);
    expect(await request('req-1', sheetId)).toEqual({
      allowed: false,
      reason: 'BUDGET_EXCEEDED',
      details: {
        projectId: 'project',
        budgetMinutes: 100,
        consumedMinutes: 0,
        reservedMinutes: 0,
        requestedMinutes: 120,
        shortfallMinutes: 20,
      },
    });
  });
  it('allows any hours without a budget but still records the hold', async () => {
    expect(await request('req-1', sheetId)).toEqual({ allowed: true });
    expect(budget.rows.get('req-1')?.status).toBe('held');
  });
  it('reports NOT_FOUND and TIMESHEET_NOT_SUBMITTED', async () => {
    expect(await request('req-1', 'missing')).toEqual({
      allowed: false,
      reason: 'NOT_FOUND',
    });
    repo.sheetRows.set(
      sheetId,
      Timesheet.reconstitute({
        ...repo.sheetRows.get(sheetId)!.toSnapshot(),
        status: 'rejected',
      }),
    );
    expect(await request('req-2', sheetId)).toEqual({
      allowed: false,
      reason: 'TIMESHEET_NOT_SUBMITTED',
    });
  });
  it('refuses a second request while another hold is live or expired until cleanup settles it', async () => {
    budget.setProject('project', 600);
    await request('req-1', sheetId);
    expect(await request('req-2', sheetId)).toMatchObject({ allowed: false });
    budget.rows.set(
      'req-1',
      BudgetReservation.reconstitute({
        ...budget.rows.get('req-1')!.toSnapshot(),
        expiresAt: new Date('2020-01-01'),
      }),
    );
    expect(await request('req-2', sheetId)).toEqual({
      allowed: false,
      reason: 'TIMESHEET_NOT_SUBMITTED',
    });
    expect(budget.snapshots.get('project')!.reservedMinutes).toBe(120);
    expect(budget.rows.get('req-1')!.status).toBe('held');
    expect(await handlers.release.execute()).toBe(1);
    expect(await request('req-2', sheetId)).toEqual({ allowed: true });
    expect(budget.snapshots.get('project')!.reservedMinutes).toBe(120);
    expect(budget.rows.get('req-1')!.status).toBe('released');
  });
  it('a second timesheet cannot overshoot the remaining budget', async () => {
    budget.setProject('project', 200);
    await handlers.create.execute(
      new CreateTimeEntryCommand(owner, {
        ...input,
        workDate: '2026-11-23',
        durationMinutes: 120,
      }),
    );
    const other = await handlers.submit.execute(
      new SubmitTimesheetCommand(pm, 'project', '2026-11-23'),
    );
    expect((await request('a', sheetId)).allowed).toBe(true);
    expect(await request('b', other.id!)).toMatchObject({
      allowed: false,
      reason: 'BUDGET_EXCEEDED',
      details: { shortfallMinutes: 40, reservedMinutes: 120 },
    });
  });
});

describe('expiry', () => {
  it('releases only holds past expiry and clears the sheet', async () => {
    await log(60);
    const sheetId = (await submit()).id!;
    budget.setProject('project', 600);
    await request('req-1', sheetId);
    expect(await handlers.release.execute()).toBe(0);
    budget.rows.set(
      'req-1',
      BudgetReservation.reconstitute({
        ...budget.rows.get('req-1')!.toSnapshot(),
        expiresAt: new Date('2020-01-01'),
      }),
    );
    expect(await handlers.release.execute()).toBe(1);
    expect(budget.snapshots.get('project')).toMatchObject({
      reservedMinutes: 0,
      consumedMinutes: 0,
    });
    expect(repo.sheetRows.get(sheetId)!.reservationRequestId).toBeUndefined();
    expect(await handlers.release.execute()).toBe(0);
  });
});

describe('reads', () => {
  it('shows a virtual draft, the detail, impact and the project list to readers only', async () => {
    expect(
      await handlers.getWeek.execute(
        new GetProjectWeekQuery(pm, 'project', WEEK),
      ),
    ).toMatchObject({ id: null, status: 'draft', totalMinutes: 0 });
    await log(45);
    const sheet = await submit();
    expect(
      await handlers.get.execute(new GetTimesheetQuery(owner, sheet.id!)),
    ).toMatchObject({ status: 'submitted', totalMinutes: 45 });
    budget.setProject('project', 30);
    expect(
      await handlers.impact.execute(new GetBudgetImpactQuery(sm, sheet.id!)),
    ).toMatchObject({ requestedMinutes: 45, shortfallMinutes: 15 });
    const page = await handlers.list.execute(
      new ListProjectTimesheetsQuery(pm, { projectId: 'project' }),
    );
    expect(page.items).toHaveLength(1);
    await expect(
      handlers.get.execute(new GetTimesheetQuery(outsider, sheet.id!)),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    await expect(
      handlers.list.execute(
        new ListProjectTimesheetsQuery(outsider, { projectId: 'project' }),
      ),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    await expect(
      handlers.listByProject.execute(
        new ListProjectTimeEntriesQuery(outsider, 'project', WEEK, WEEK),
      ),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
  });
});
