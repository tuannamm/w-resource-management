import { FakeClock, FakeFacts, FakeIds, FakeRepository } from './fakes.spec';
import { makeHandlers } from './handler-fixture';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
  ApproveTimesheetCommand,
  RejectTimesheetCommand,
  ReopenTimesheetCommand,
} from './time-tracking.commands';
import {
  ListProjectTimeEntriesQuery,
  GetMyTimesheetQuery,
  GetTimesheetQuery,
  ListTimesheetsQuery,
} from './time-tracking.queries';
const owner = { userId: 'owner', permissions: new Set<string>() };
const outsider = { userId: 'outside', permissions: new Set<string>() };
const input = {
  projectId: 'project',
  workDate: '2026-11-30',
  durationMinutes: 60,
};
let repo: FakeRepository;
let facts: FakeFacts;
let handlers: ReturnType<typeof makeHandlers>;
beforeEach(() => {
  repo = new FakeRepository();
  facts = new FakeFacts();
  handlers = makeHandlers(repo, facts, new FakeClock(), new FakeIds());
});
it('creates defaults and returns the same entry on retry even after the week locks', async () => {
  const first = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, input, 'retry'),
  );
  await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  expect(
    await handlers.create.execute(
      new CreateTimeEntryCommand(owner, input, 'retry'),
    ),
  ).toEqual(first);
  expect(first.taskId).toBeNull();
  expect(first.billable).toBe(false);
});
it('makes a virtual draft with seven days without writing it', async () => {
  const sheet = await handlers.getMine.execute(
    new GetMyTimesheetQuery(owner, '2026-11-30'),
  );
  expect(sheet).toMatchObject({
    id: null,
    version: 0,
    status: 'draft',
    entries: [],
    totalMinutes: 0,
  });
  expect(Object.keys(sheet.dailyMinutes)).toHaveLength(7);
  expect(repo.sheetRows.size).toBe(0);
});
it('submits an empty week and follows reject/resubmit/approve/reopen', async () => {
  const first = await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  expect(first).toMatchObject({
    status: 'submitted',
    version: 1,
    totalMinutes: 0,
  });
  const id = first.id!;
  await handlers.reject.execute(
    new RejectTimesheetCommand(outsider, id, 'fix'),
  );
  const submitted = await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  expect(submitted).not.toHaveProperty('reviewNote');
  await handlers.approve.execute(new ApproveTimesheetCommand(outsider, id));
  expect(
    await handlers.reopen.execute(new ReopenTimesheetCommand(outsider, id)),
  ).toMatchObject({
    status: 'draft',
    version: 5,
  });
});
it('prevents self approval, rejection and reopening', async () => {
  const sheet = await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  await expect(
    handlers.approve.execute(
      new ApproveTimesheetCommand(owner, sheet.id!, 'note'),
    ),
  ).rejects.toThrow(
    expect.objectContaining({ code: 'SELF_APPROVAL_FORBIDDEN' }),
  );
  await expect(
    handlers.reject.execute(
      new RejectTimesheetCommand(owner, sheet.id!, 'note'),
    ),
  ).rejects.toThrow(
    expect.objectContaining({ code: 'SELF_APPROVAL_FORBIDDEN' }),
  );
  await expect(
    handlers.reopen.execute(new ReopenTimesheetCommand(owner, sheet.id!)),
  ).rejects.toThrow(
    expect.objectContaining({ code: 'SELF_APPROVAL_FORBIDDEN' }),
  );
});
it('rejects repeated submit', async () => {
  await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  await expect(
    handlers.submit.execute(new SubmitTimesheetCommand(owner, '2026-11-30')),
  ).rejects.toThrow(expect.objectContaining({ code: 'INVALID_TRANSITION' }));
});
it('enforces inclusive 1440 daily minutes and excludes the current entry on update', async () => {
  const entry = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, {
      ...input,
      durationMinutes: 1440,
    }),
  );
  await expect(
    handlers.create.execute(new CreateTimeEntryCommand(owner, input)),
  ).rejects.toThrow(expect.objectContaining({ code: 'DAILY_LIMIT_EXCEEDED' }));
  expect(
    await handlers.update.execute(
      new UpdateTimeEntryCommand(owner, entry.id, { note: 'same duration' }),
    ),
  ).toMatchObject({ durationMinutes: 1440 });
});
it('counts only the new day when moving an entry', async () => {
  const entry = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, {
      ...input,
      workDate: '2026-11-29',
      durationMinutes: 1400,
    }),
  );
  await handlers.create.execute(new CreateTimeEntryCommand(owner, input));
  await expect(
    handlers.update.execute(
      new UpdateTimeEntryCommand(owner, entry.id, { workDate: '2026-11-30' }),
    ),
  ).rejects.toThrow(expect.objectContaining({ code: 'DAILY_LIMIT_EXCEEDED' }));
});
it.each(['submitted', 'approved'] as const)(
  'blocks create/update/delete with %s week',
  async (status) => {
    const entry = await handlers.create.execute(
      new CreateTimeEntryCommand(owner, input),
    );
    const sheet = await handlers.submit.execute(
      new SubmitTimesheetCommand(owner, '2026-11-30'),
    );
    if (status === 'approved')
      await handlers.approve.execute(
        new ApproveTimesheetCommand(outsider, sheet.id!),
      );
    await expect(
      handlers.create.execute(new CreateTimeEntryCommand(owner, input)),
    ).rejects.toThrow(expect.objectContaining({ code: 'TIMESHEET_LOCKED' }));
    await expect(
      handlers.update.execute(
        new UpdateTimeEntryCommand(owner, entry.id, { workDate: '2026-11-23' }),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'TIMESHEET_LOCKED' }));
    await expect(
      handlers.delete.execute(new DeleteTimeEntryCommand(owner, entry.id)),
    ).rejects.toThrow(expect.objectContaining({ code: 'TIMESHEET_LOCKED' }));
  },
);
it('checks the destination week when moving an entry', async () => {
  const entry = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, {
      ...input,
      workDate: '2026-11-29',
    }),
  );
  await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  await expect(
    handlers.update.execute(
      new UpdateTimeEntryCommand(owner, entry.id, { workDate: '2026-11-30' }),
    ),
  ).rejects.toThrow(expect.objectContaining({ code: 'TIMESHEET_LOCKED' }));
});
it('rejects future date using the clock local day', async () => {
  await expect(
    handlers.create.execute(
      new CreateTimeEntryCommand(owner, { ...input, workDate: '2026-12-02' }),
    ),
  ).rejects.toThrow(expect.objectContaining({ code: 'FUTURE_WORK_DATE' }));
  await expect(
    handlers.create.execute(
      new CreateTimeEntryCommand(owner, { ...input, workDate: '2026-12-01' }),
    ),
  ).resolves.toBeDefined();
});
it('enforces task/project relation on both create and update', async () => {
  const entry = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, input),
  );
  facts.validTask = false;
  await expect(
    handlers.create.execute(
      new CreateTimeEntryCommand(owner, { ...input, taskId: 'task' }),
    ),
  ).rejects.toThrow(expect.objectContaining({ code: 'TASK_PROJECT_MISMATCH' }));
  await expect(
    handlers.update.execute(
      new UpdateTimeEntryCommand(owner, entry.id, { taskId: 'task' }),
    ),
  ).rejects.toThrow(expect.objectContaining({ code: 'TASK_PROJECT_MISMATCH' }));
});
it('rechecks project active status on update', async () => {
  const entry = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, input),
  );
  facts.value!.status = 'archived';
  await expect(
    handlers.update.execute(
      new UpdateTimeEntryCommand(owner, entry.id, { note: 'new' }),
    ),
  ).rejects.toThrow(expect.objectContaining({ code: 'PROJECT_ARCHIVED' }));
});
it('hides absent projects and entries owned by others', async () => {
  await expect(
    handlers.create.execute(new CreateTimeEntryCommand(outsider, input)),
  ).rejects.toThrow(expect.objectContaining({ code: 'PROJECT_NOT_FOUND' }));
  const entry = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, input),
  );
  await expect(
    handlers.update.execute(new UpdateTimeEntryCommand(outsider, entry.id, {})),
  ).rejects.toThrow(expect.objectContaining({ code: 'TIME_ENTRY_NOT_FOUND' }));
  await expect(
    handlers.delete.execute(new DeleteTimeEntryCommand(outsider, entry.id)),
  ).rejects.toThrow(expect.objectContaining({ code: 'TIME_ENTRY_NOT_FOUND' }));
});
it('distinguishes visible project from allowed project time reads', async () => {
  await expect(
    handlers.listByProject.execute(
      new ListProjectTimeEntriesQuery(
        owner,
        'project',
        input.workDate,
        input.workDate,
      ),
    ),
  ).rejects.toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  await expect(
    handlers.listByProject.execute(
      new ListProjectTimeEntriesQuery(
        outsider,
        'project',
        input.workDate,
        input.workDate,
      ),
    ),
  ).rejects.toThrow(expect.objectContaining({ code: 'PROJECT_NOT_FOUND' }));
  for (const permission of [
    'projects:read-all',
    'projects:manage-all',
    'timesheets:read-all',
  ])
    await expect(
      handlers.listByProject.execute(
        new ListProjectTimeEntriesQuery(
          { ...outsider, permissions: new Set([permission]) },
          'project',
          input.workDate,
          input.workDate,
        ),
      ),
    ).resolves.toEqual({
      items: [],
      pageInfo: {
        limit: 20,
        hasNext: false,
        hasPrev: false,
        nextCursor: null,
        prevCursor: null,
      },
    });
});
it('get includes entries while list/submit/review exclude them', async () => {
  await handlers.create.execute(new CreateTimeEntryCommand(owner, input));
  const sheet = await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  expect(sheet).not.toHaveProperty('entries');
  expect(
    await handlers.get.execute(new GetTimesheetQuery(sheet.id!)),
  ).toMatchObject({
    totalMinutes: 60,
    entries: [expect.objectContaining({ durationMinutes: 60 })],
  });
  const list = await handlers.list.execute(
    new ListTimesheetsQuery({ limit: 10 }),
  );
  expect(list.items[0]).not.toHaveProperty('entries');
  expect(list.pageInfo).toMatchObject({ limit: 10, hasNext: false });
});

it('creates a new entry when a deleted entry idempotency key is retried', async () => {
  const first = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, input, 'deleted-key'),
  );
  await handlers.delete.execute(new DeleteTimeEntryCommand(owner, first.id));
  const retried = await handlers.create.execute(
    new CreateTimeEntryCommand(owner, input, 'deleted-key'),
  );
  expect(retried.id).not.toBe(first.id);
  expect(repo.entryRows.size).toBe(1);
});
