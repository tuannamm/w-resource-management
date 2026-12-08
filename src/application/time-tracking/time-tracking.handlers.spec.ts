import {
  FakeClock,
  FakeFacts,
  FakeIds,
  FakeRepository,
  FakeUserLabels,
} from './fakes.spec';
import { makeHandlers } from './handler-fixture';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
} from './time-tracking.commands';
import {
  ListProjectTimeEntriesQuery,
  GetMyTimesheetQuery,
  GetTimesheetQuery,
  ListTimesheetsQuery,
} from './time-tracking.queries';
import type { TimesheetSubmittedPayload } from '../ports/task-completion.ports';
const owner = { userId: 'owner', permissions: new Set<string>() };
const outsider = { userId: 'outside', permissions: new Set<string>() };
const input = {
  projectId: 'project',
  workDate: '2026-11-30',
  durationMinutes: 60,
};
let repo: FakeRepository;
let facts: FakeFacts;
let userLabels: FakeUserLabels;
let published: TimesheetSubmittedPayload[];
let handlers: ReturnType<typeof makeHandlers>;
beforeEach(() => {
  repo = new FakeRepository();
  facts = new FakeFacts();
  userLabels = new FakeUserLabels();
  published = [];
  handlers = makeHandlers(repo, facts, new FakeClock(), new FakeIds(), {
    userLabels,
    events: {
      publish: (data) => {
        published.push(data);
      },
    },
  });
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
it('submits an empty week, publishes timesheet.submitted with resolved userLabel, and allows resubmission after rejection', async () => {
  userLabels.labels.set(owner.userId, 'Alice Nguyen');
  const first = await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  expect(first).toMatchObject({
    status: 'submitted',
    version: 1,
    totalMinutes: 0,
  });
  expect(published).toEqual([
    {
      timesheetId: first.id,
      userId: owner.userId,
      weekStart: '2026-11-30',
      userLabel: 'Alice Nguyen',
    },
  ]);
  const stored = repo.sheetRows.get(first.id!)!;
  repo.sheetRows.set(first.id!, {
    ...stored,
    status: 'rejected',
    reviewedBy: outsider.userId,
    reviewedAt: new Date('2026-12-01T00:00:00Z'),
    reviewNote: 'fix',
    version: 2,
  });
  userLabels.labels.delete(owner.userId);
  const submitted = await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  expect(submitted).not.toHaveProperty('reviewNote');
  expect(submitted).not.toHaveProperty('reviewedBy');
  expect(submitted.version).toBe(3);
  expect(published[1]).toEqual({
    timesheetId: first.id,
    userId: owner.userId,
    weekStart: '2026-11-30',
    userLabel: owner.userId,
  });
});
it('rejects submitting an already approved timesheet', async () => {
  const first = await handlers.submit.execute(
    new SubmitTimesheetCommand(owner, '2026-11-30'),
  );
  const stored = repo.sheetRows.get(first.id!)!;
  repo.sheetRows.set(first.id!, {
    ...stored,
    status: 'approved',
    version: 2,
  });
  await expect(
    handlers.submit.execute(new SubmitTimesheetCommand(owner, '2026-11-30')),
  ).rejects.toThrow(expect.objectContaining({ code: 'INVALID_TRANSITION' }));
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
    if (status === 'approved') {
      const stored = repo.sheetRows.get(sheet.id!)!;
      repo.sheetRows.set(sheet.id!, {
        ...stored,
        status: 'approved',
        version: 2,
      });
    }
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
