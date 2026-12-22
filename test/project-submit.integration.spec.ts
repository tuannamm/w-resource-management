import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { createResourceTestIndexes } from './index-specs';
import { TASK_TYPE_ID } from './helpers/types';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { createConnection, type Connection } from 'mongoose';
import { UnitOfWork } from '@lib-infrastructure/database';
import { Project } from '../src/domain/project/project';
import { TimeEntry } from '../src/domain/time-tracking/time-tracking';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import { MongoProjectReviewRepository } from '../src/infrastructure/persistence/mongoose/project-review.repository';
import { MongooseTimeTrackingRepository } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-time-tracking.repository';
import { MongooseBudgetRepository } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-budget.repository';
import { MongooseProjectFactsAdapter } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-project-facts.adapter';
import { noopListViewProjector } from '../src/application/ports/list-views.ports';
import type { ProjectReviewPublisher } from '../src/application/ports/project-review.ports';
import {
  ProjectSubmissionHandler,
  ProjectReviewEntryHandler,
} from '../src/application/project-review/project-review.handlers';
import { ProjectSettlementHandler } from '../src/application/project-review/project-settlement.handler';
import { makeHandlers } from '../src/application/time-tracking/handler-fixture';
import {
  ReleaseExpiredReservationsHandler,
  ReserveBudgetHandler,
} from '../src/application/time-tracking/budget.handlers';
import {
  AddProjectMemberHandler,
  RemoveProjectMemberHandler,
} from '../src/application/commands/member-command.handlers';
import {
  CreateTaskHandler,
  UpdateTaskHandler,
  DeleteTaskHandler,
  AssignTaskHandler,
  ChangeTaskStatusHandler,
} from '../src/application/commands/task-command.handlers';
import {
  CreateTaskCommand,
  UpdateTaskCommand,
  DeleteTaskCommand,
  AssignTaskCommand,
  ChangeTaskStatusCommand,
} from '../src/application/commands/task.commands';
import {
  AddProjectMemberCommand,
  RemoveProjectMemberCommand,
} from '../src/application/commands/member.commands';
import {
  ArchiveProjectHandler,
  RestoreProjectHandler,
  SetProjectManagerHandler,
  UpdateProjectHandler,
} from '../src/application/commands/project-command.handlers';
import {
  ArchiveProjectCommand,
  RestoreProjectCommand,
  SetProjectManagerCommand,
  UpdateProjectCommand,
} from '../src/application/commands/project.commands';
import {
  CreateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
  UpdateTimeEntryCommand,
  ReviewUpdateEntryCommand,
  ReserveBudgetCommand,
} from '../src/application/time-tracking/time-tracking.commands';
import { ApplyApprovalDecisionHandler } from '../src/application/commands/apply-approval-decision.handler';

const NOW = new Date('2026-12-10T10:00:00Z');
const WEEK = '2026-11-30';
const actor = (permission?: string) => ({
  userId: randomUUID(),
  permissions: new Set(permission ? [permission] : []),
});
const pm = actor(),
  member = actor(),
  sm = actor('approvals:decide');
const clock = { now: () => NOW, today: () => '2026-12-10' };
const resourceClock = { now: () => NOW.toISOString() };
const noop = { publish: async () => undefined };

describe('project submission and settlement on real Mongo', () => {
  let connection: Connection,
    uow: UnitOfWork,
    projects: MongoProjectRepository,
    tasks: MongoTaskRepository;
  let review: MongoProjectReviewRepository,
    entries: MongooseTimeTrackingRepository,
    budget: MongooseBudgetRepository;
  let submit: ProjectSubmissionHandler,
    edits: ProjectReviewEntryHandler,
    settlement: ProjectSettlementHandler;
  let time: ReturnType<typeof makeHandlers>;
  let events: ProjectReviewPublisher;
  const db = () => connection.db!;
  const project = async (id: string) => (await projects.find(id))!;
  async function seed(budgetMinutes = 600) {
    const projectId = randomUUID(),
      taskId = randomUUID(),
      entryId = randomUUID(),
      sheetId = randomUUID();
    await projects.create(
      Project.create({
        id: projectId,
        key: `P${projectId.slice(0, 7)}`,
        name: 'Review project',
        status: 'active',
        managerId: pm.userId,
        managerAssignedBy: pm.userId,
        managerAssignedAt: NOW.toISOString(),
        members: [
          {
            userId: member.userId,
            addedBy: pm.userId,
            addedAt: NOW.toISOString(),
          },
        ],
        budgetMinutes,
        consumedMinutes: 60,
        reservedMinutes: 0,
        createdBy: pm.userId,
        createdAt: NOW.toISOString(),
        updatedAt: NOW.toISOString(),
        version: 1,
        deletedAt: null,
      }),
    );
    await db().collection<any>('tasks').insertOne({
      _id: taskId,
      projectId,
      number: 1,
      title: 'Done task',
      status: 'done',
      assigneeId: member.userId,
      reporterId: pm.userId,
      createdBy: pm.userId,
      labels: [],
      priority: 'medium',
      version: 1,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await db()
      .collection<any>('task_counters')
      .insertOne({ _id: projectId, seq: 1 });
    await entries.createEntry(
      TimeEntry.create({
        id: entryId,
        projectId,
        taskId,
        userId: member.userId,
        createdBy: member.userId,
        workDate: WEEK,
        weekStart: WEEK,
        durationMinutes: 60,
        billable: false,
        approval: {
          approvedBy: sm.userId,
          approvedAt: NOW,
          approvedMinutes: 60,
        },
        createdAt: NOW,
        updatedAt: NOW,
        version: 1,
      }),
    );
    await db().collection<any>('timesheets').insertOne({
      _id: sheetId,
      projectId,
      weekStart: WEEK,
      status: 'approved',
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      round: 1,
    });
    return { projectId, taskId, entryId, sheetId };
  }
  const decision = (
    projectId: string,
    requestId = randomUUID(),
    kind: 'approved' | 'rejected' = 'approved',
    note?: string,
  ) =>
    settlement.decide({
      subject: { type: 'project', id: projectId },
      requestId,
      decision: kind,
      decidedBy: sm.userId,
      occurredAt: NOW.toISOString(),
      note,
    });
  beforeAll(async () => {
    connection = await createConnection(requireTestEnv('TIME_TRACKING_MONGO_URI'), {
      dbName: `ps1_${randomUUID()}`,
      autoIndex: false,
    }).asPromise();
    uow = new UnitOfWork(connection);
    projects = new MongoProjectRepository(connection, uow);
    tasks = new MongoTaskRepository(connection, uow);
    review = new MongoProjectReviewRepository(connection, uow);
    entries = new MongooseTimeTrackingRepository(connection, uow);
    budget = new MongooseBudgetRepository(connection, uow);
    await createResourceTestIndexes(connection);
    events = {
      submitted: jest.fn(async () => undefined),
      approved: jest.fn(async () => undefined),
      rejected: jest.fn(async () => undefined),
      entryChanged: jest.fn(async () => undefined),
    };
    const facts = new MongooseProjectFactsAdapter(connection);
    submit = new ProjectSubmissionHandler(
      projects,
      review,
      clock,
      uow,
      events,
      noopListViewProjector,
      budget,
    );
    edits = new ProjectReviewEntryHandler(
      projects,
      review,
      entries,
      facts,
      clock,
      { next: randomUUID },
      uow,
      events,
      budget,
    );
    settlement = new ProjectSettlementHandler(
      projects,
      review,
      entries,
      budget,
      clock,
      uow,
      events,
      noopListViewProjector,
    );
    time = makeHandlers(entries, facts, clock, { next: randomUUID }, budget, {
      uow,
      revisions: projects,
    });
  });
  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    // Every seed reuses the same member, so keep days under the 1440-minute cap.
    await db().collection('time_entries').deleteMany({});
  });

  it('PS-D1 readiness lists no tasks, unfinished tasks, unapproved weeks and pending approvals', async () => {
    const p = await seed();
    await db().collection('tasks').deleteMany({ projectId: p.projectId });
    expect((await submit.readiness(pm, p.projectId)).reasons).toContainEqual({
      code: 'NO_TASKS',
    });
    await expect(submit.submit(sm, p.projectId)).rejects.toMatchObject({
      code: 'NOT_PROJECT_MANAGER',
    });
    await db().collection<any>('tasks').insertOne({
      _id: p.taskId,
      projectId: p.projectId,
      number: 1,
      status: 'in_review',
      deletedAt: null,
    });
    await db()
      .collection('timesheets')
      .updateOne({ projectId: p.projectId }, { $set: { status: 'submitted' } });
    await db()
      .collection<any>('task_list_view')
      .insertOne({
        _id: p.taskId,
        projectId: p.projectId,
        approval: { pending: true, requestId: 'task-request' },
      });
    const readiness = await submit.readiness(sm, p.projectId);
    expect(readiness.ready).toBe(false);
    expect(readiness.reasons.map((r) => r.code)).toEqual([
      'TASK_NOT_DONE',
      'WEEK_NOT_APPROVED',
      'APPROVAL_PENDING',
      'APPROVAL_PENDING',
    ]);
    await expect(submit.submit(pm, p.projectId)).rejects.toMatchObject({
      code: 'PROJECT_NOT_READY',
      details: { reasons: readiness.reasons },
    });
  });

  it('legacy projects load with round zero; completed archive/restore stays completed', async () => {
    const p = await seed();
    await db()
      .collection('projects')
      .updateOne(
        { _id: p.projectId as never },
        { $unset: { reviewRound: '' } },
      );
    expect((await project(p.projectId)).reviewRound).toBe(0);
    await submit.submit(pm, p.projectId);
    await decision(p.projectId);
    const archive = new ArchiveProjectHandler(projects, resourceClock, uow);
    const restore = new RestoreProjectHandler(projects, resourceClock, uow);
    await archive.execute(new ArchiveProjectCommand(pm, p.projectId));
    await restore.execute(new RestoreProjectCommand(pm, p.projectId));
    expect((await project(p.projectId)).status).toBe('completed');
    await expect(submit.submit(pm, p.projectId)).rejects.toMatchObject({
      code: 'PROJECT_LOCKED',
    });
  });

  it.each([
    ['submitted', 'PROJECT_LOCKED'],
    ['completed', 'PROJECT_LOCKED'],
    ['archived', 'PROJECT_ARCHIVED'],
  ] as const)(
    'PS-D2 every ordinary mutation of a %s project rejects %s',
    async (status, code) => {
      const p = await seed();
      // Keep an unreviewed row too, so ownership checks cannot mask the project lock.
      await db()
        .collection('time_entries')
        .updateOne({ _id: p.entryId as never }, { $set: { approval: null } });
      await db()
        .collection('projects')
        .updateOne({ _id: p.projectId as never }, { $set: { status } });
      const actions = [
        () =>
          new CreateTaskHandler(
            projects,
            tasks,
            resourceClock,
            { next: randomUUID },
            uow,
            noop,
          ).execute(
            new CreateTaskCommand(pm, p.projectId, {
              typeId: TASK_TYPE_ID,
              title: 'New',
            }),
          ),
        () =>
          new UpdateTaskHandler(projects, tasks, resourceClock, uow).execute(
            new UpdateTaskCommand(pm, p.taskId, { title: 'Edit' }),
          ),
        () =>
          new DeleteTaskHandler(projects, tasks, resourceClock, uow).execute(
            new DeleteTaskCommand(pm, p.taskId),
          ),
        () =>
          new AssignTaskHandler(
            projects,
            tasks,
            resourceClock,
            uow,
            noop,
          ).execute(new AssignTaskCommand(pm, p.taskId, pm.userId)),
        () =>
          new ChangeTaskStatusHandler(
            projects,
            tasks,
            resourceClock,
            uow,
            noop,
          ).execute(new ChangeTaskStatusCommand(pm, p.taskId, 'in_progress')),
        () =>
          time.create.execute(
            new CreateTimeEntryCommand(member, {
              projectId: p.projectId,
              taskId: p.taskId,
              workDate: WEEK,
              durationMinutes: 15,
            }),
          ),
        () =>
          time.update.execute(
            new UpdateTimeEntryCommand(member, p.entryId, {
              durationMinutes: 30,
            }),
          ),
        () =>
          time.delete.execute(new DeleteTimeEntryCommand(member, p.entryId)),
        () =>
          time.submit.execute(
            new SubmitTimesheetCommand(pm, p.projectId, WEEK, true),
          ),
        () =>
          new AddProjectMemberHandler(
            projects,
            resourceClock,
            uow,
            noop,
          ).execute(new AddProjectMemberCommand(pm, p.projectId, randomUUID())),
        () =>
          new RemoveProjectMemberHandler(
            projects,
            tasks,
            resourceClock,
            uow,
          ).execute(
            new RemoveProjectMemberCommand(pm, p.projectId, member.userId),
          ),
        () =>
          new SetProjectManagerHandler(
            projects,
            resourceClock,
            uow,
            noop,
          ).execute(
            new SetProjectManagerCommand(pm, p.projectId, randomUUID()),
          ),
        () =>
          new UpdateProjectHandler(projects, resourceClock, uow).execute(
            new UpdateProjectCommand(pm, p.projectId, { name: 'Changed' }),
          ),
        () =>
          time.reviewUpdate.execute(
            new ReviewUpdateEntryCommand(sm, p.sheetId, p.entryId, {
              durationMinutes: 30,
            }),
          ),
      ];
      for (const action of actions)
        await expect(action()).rejects.toMatchObject({ code });
      if (status === 'submitted')
        await expect(
          new ArchiveProjectHandler(projects, resourceClock, uow).execute(
            new ArchiveProjectCommand(pm, p.projectId),
          ),
        ).rejects.toMatchObject({ code: 'PROJECT_LOCKED' });
    },
  );

  it('PS-D3/4 adjusts, adds and deletes all-week entries, preserves originals and settles signed delta exactly once', async () => {
    const p = await seed();
    const submitted = await submit.submit(pm, p.projectId);
    const changed = await edits.change(sm, p.projectId, 1, p.entryId, 1, {
      durationMinutes: 90,
    });
    expect(changed.budget.pendingSettlementDelta).toBe(30);
    await expect(
      edits.change(sm, p.projectId, 1, p.entryId, 1, { durationMinutes: 120 }),
    ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
    const added = await edits.add(sm, p.projectId, 1, submitted.version, {
      taskId: p.taskId,
      workDate: '2026-12-07',
      durationMinutes: 45,
    });
    expect(added.entry).toMatchObject({
      userId: sm.userId,
      addedBySm: true,
      weekStart: '2026-12-07',
    });
    await edits.change(
      sm,
      p.projectId,
      1,
      p.entryId,
      changed.entry.version,
      null,
    );
    const requestId = randomUUID();
    expect(await settlement.reserve(requestId, p.projectId)).toEqual({
      allowed: true,
    });
    expect(await settlement.reserve(requestId, p.projectId)).toEqual({
      allowed: true,
    });
    expect((await budget.reservation(requestId))!.status).toBe('guarded');
    await expect(
      edits.change(sm, p.projectId, 1, added.entry.id, 1, {}),
    ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });
    expect(await decision(p.projectId, requestId)).toBe('applied');
    expect(await decision(p.projectId, requestId)).toBe('ignored');
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 45,
      reservedMinutes: 0,
    });
    const all = await review.entries(p.projectId);
    expect(all.find((e) => e.id === p.entryId)?.approval?.approvedMinutes).toBe(
      0,
    );
    expect(
      all.find((e) => e.id === added.entry.id)?.approval?.approvedMinutes,
    ).toBe(45);
    expect(events.approved).toHaveBeenCalledWith(
      expect.objectContaining({
        settledMinutes: -15,
        requestId,
        managerId: pm.userId,
      }),
    );
  });

  it('PS-D4 budget overage rolls back hold, lower edits allow positive reserve and completion', async () => {
    const p = await seed(75);
    await submit.submit(pm, p.projectId);
    await edits.change(sm, p.projectId, 1, p.entryId, 1, {
      durationMinutes: 120,
    });
    const requestId = randomUUID();
    expect(await settlement.reserve(requestId, p.projectId)).toMatchObject({
      allowed: false,
      reason: 'BUDGET_EXCEEDED',
      details: {
        budgetMinutes: 75,
        consumedMinutes: 60,
        reservedMinutes: 0,
        requestedMinutes: 60,
        shortfallMinutes: 45,
      },
    });
    expect((await project(p.projectId)).reservationRequestId).toBeUndefined();
    const reduced = await edits.change(sm, p.projectId, 1, p.entryId, 2, {
      durationMinutes: 75,
    });
    expect(reduced.budget.overBudget).toBe(false);
    await settlement.reserve(requestId, p.projectId);
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 60,
      reservedMinutes: 15,
    });
    await decision(p.projectId, requestId);
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 75,
      reservedMinutes: 0,
    });
    expect((await project(p.projectId)).status).toBe('completed');
  });

  it('review query pages all weeks including deletions, returns member/task/week totals and budget preview', async () => {
    const p = await seed(90);
    const submitted = await submit.submit(pm, p.projectId);
    await edits.change(sm, p.projectId, 1, p.entryId, 1, null);
    await edits.add(sm, p.projectId, 1, submitted.version, {
      taskId: p.taskId,
      workDate: '2026-12-01',
      durationMinutes: 120,
    });
    await edits.add(sm, p.projectId, 1, submitted.version, {
      taskId: p.taskId,
      workDate: '2026-12-07',
      durationMinutes: 30,
    });
    await expect(
      submit.reviewEntries(pm, p.projectId, {}),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const first = await submit.reviewEntries(sm, p.projectId, { limit: 1 });
    expect(first.entries.items).toHaveLength(1);
    expect(first.entries.pageInfo.hasNext).toBe(true);
    const next = await submit.reviewEntries(sm, p.projectId, {
      limit: 1,
      cursor: first.entries.pageInfo.nextCursor!,
    });
    expect(next.entries.items[0].id).not.toBe(first.entries.items[0].id);
    expect(first.totals).toEqual({
      totalMinutes: 150,
      byMember: [{ userId: sm.userId, durationMinutes: 150 }],
      byTask: [{ taskId: p.taskId, durationMinutes: 150 }],
      byWeek: [
        { weekStart: WEEK, durationMinutes: 120 },
        { weekStart: '2026-12-07', durationMinutes: 30 },
      ],
    });
    expect(first.budget).toMatchObject({
      budgetMinutes: 90,
      consumedMinutes: 60,
      reservedMinutes: 0,
      pendingSettlementDelta: 90,
      overBudget: true,
      shortfallMinutes: 60,
    });
  });

  it('PS-D5 rejection requires reason, releases hold, retains SM edits and rejects stale rounds before created', async () => {
    const p = await seed();
    await submit.submit(pm, p.projectId);
    await edits.change(sm, p.projectId, 1, p.entryId, 1, {
      durationMinutes: 90,
    });
    const first = randomUUID();
    await settlement.reserve(first, p.projectId);
    await expect(
      decision(p.projectId, first, 'rejected'),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await decision(p.projectId, first, 'rejected', 'Please revise');
    expect(events.rejected).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'Please revise', reasonCode: null }),
    );
    expect(
      (await submit.reviewEntries(sm, p.projectId, {})).project.decision,
    ).toMatchObject({ note: 'Please revise', reasonCode: null });
    expect((await project(p.projectId)).status).toBe('active');
    expect((await entries.entry(p.entryId))?.durationMinutes).toBe(90);
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 60,
      reservedMinutes: 0,
    });
    await submit.submit(pm, p.projectId);
    expect((await project(p.projectId)).reviewRound).toBe(2);
    await expect(
      edits.change(sm, p.projectId, 1, p.entryId, 2, {}),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_SUBMITTED' });
    expect(await decision(p.projectId, first)).toBe('ignored');
    expect(await settlement.reserve(first, p.projectId)).toMatchObject({
      allowed: false,
    });
    await uow.run(() => settlement.created(p.projectId, first));
    expect(
      (await project(p.projectId)).currentApprovalRequestId,
    ).toBeUndefined();
    const second = randomUUID();
    expect(await decision(p.projectId, second)).toBe('applied');
    await uow.run(() => settlement.created(p.projectId, second));
    expect((await project(p.projectId)).status).toBe('completed');
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 90,
      reservedMinutes: 0,
    });
    await expect(
      edits.change(sm, p.projectId, 1, p.entryId, 2, {}),
    ).rejects.toMatchObject({ code: 'PROJECT_COMPLETED' });
  });

  it('binds precheck before created, ignores wrong current request, and holds zero-delta edits until decision', async () => {
    const p = await seed();
    await submit.submit(pm, p.projectId);
    const requestId = randomUUID();
    expect(await settlement.reserve(requestId, p.projectId)).toEqual({
      allowed: true,
    });
    await uow.run(() => settlement.created(p.projectId, requestId));
    expect((await project(p.projectId)).currentApprovalRequestId).toBe(
      requestId,
    );
    expect(await decision(p.projectId)).toBe('ignored');
    await expect(
      edits.change(sm, p.projectId, 1, p.entryId, 1, {}),
    ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });
    await decision(p.projectId, requestId);
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 60,
      reservedMinutes: 0,
    });
  });

  it('expiry reconciles authoritative rejected/not_found to active and commits confirmed approved holds', async () => {
    for (const status of ['rejected', 'not_found', 'approved'] as const) {
      const p = await seed(90);
      await submit.submit(pm, p.projectId);
      await edits.change(sm, p.projectId, 1, p.entryId, 1, {
        durationMinutes: 90,
      });
      const requestId = randomUUID();
      await settlement.reserve(requestId, p.projectId);
      expect(await settlement.reconcile(requestId, status)).toBe(true);
      if (status !== 'approved') {
        const expected =
          status === 'rejected'
            ? {
                reasonCode: 'APPROVAL_REJECTED',
                note: 'Yêu cầu duyệt đã bị từ chối.',
              }
            : {
                reasonCode: 'APPROVAL_EXPIRED',
                note: 'Yêu cầu duyệt đã hết hạn hoặc không còn tồn tại; vui lòng nộp lại.',
              };
        expect((await project(p.projectId)).decision).toMatchObject(expected);
        expect(events.rejected).toHaveBeenLastCalledWith(
          expect.objectContaining({
            reason: expected.note,
            reasonCode: expected.reasonCode,
          }),
        );
      }
      expect((await project(p.projectId)).status).toBe(
        status === 'approved' ? 'submitted' : 'active',
      );
      expect(await budget.snapshot(p.projectId)).toMatchObject({
        reservedMinutes: 0,
        consumedMinutes: status === 'approved' ? 90 : 60,
      });
      if (status === 'approved') {
        expect(
          (await submit.reviewEntries(sm, p.projectId, {})).budget,
        ).toMatchObject({
          consumedMinutes: 90,
          reservedMinutes: 0,
          pendingSettlementDelta: 30,
          overBudget: false,
          shortfallMinutes: 0,
        });
        await decision(p.projectId, requestId);
        expect(await budget.snapshot(p.projectId)).toMatchObject({
          consumedMinutes: 90,
          reservedMinutes: 0,
        });
      }
    }
  });

  it('shared expiry cleanup consults approval status, preserves pending/unavailable holds and dispatches project release', async () => {
    const p = await seed();
    await submit.submit(pm, p.projectId);
    await edits.change(sm, p.projectId, 1, p.entryId, 1, {
      durationMinutes: 90,
    });
    const requestId = randomUUID();
    await settlement.reserve(requestId, p.projectId);
    await db()
      .collection('budget_reservations')
      .updateOne(
        { _id: requestId as never },
        { $set: { expiresAt: new Date(NOW.getTime() - 1000) } },
      );
    let status: 'pending' | 'unavailable' | 'rejected' = 'pending';
    const lookup = jest.fn(async () => {
      if (status === 'unavailable') throw new Error('offline');
      return status;
    });
    const cleanup = new ReleaseExpiredReservationsHandler(
      entries,
      budget,
      clock,
      uow,
      { status: lookup },
    );
    cleanup.setProjectReconciler((id, state) =>
      settlement.reconcile(id, state),
    );
    expect(await cleanup.execute()).toBe(0);
    status = 'unavailable';
    expect(await cleanup.execute()).toBe(0);
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      reservedMinutes: 30,
    });
    status = 'rejected';
    expect(await cleanup.execute()).toBe(1);
    expect(lookup).toHaveBeenCalledWith(requestId);
    expect((await project(p.projectId)).status).toBe('active');
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 60,
      reservedMinutes: 0,
    });
  });

  it.each(['task create', 'entry create', 'timesheet submit', 'member add'])(
    'race submit versus %s rechecks after conditional project-write conflict',
    async (kind) => {
      const p = await seed();
      const original = review.readiness.bind(review);
      let release!: () => void, reached!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const ready = new Promise<void>((r) => {
        reached = r;
      });
      let paused = false;
      const spy = jest
        .spyOn(review, 'readiness')
        .mockImplementation(async (value) => {
          const reasons = await original(value);
          if (value.id === p.projectId && !paused) {
            paused = true;
            reached();
            await gate;
          }
          return reasons;
        });
      const submitting = submit.submit(pm, p.projectId).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      await ready;
      try {
        if (kind === 'task create')
          await new CreateTaskHandler(
            projects,
            tasks,
            resourceClock,
            { next: randomUUID },
            uow,
            noop,
          ).execute(
            new CreateTaskCommand(pm, p.projectId, {
              typeId: TASK_TYPE_ID,
              title: 'Concurrent task',
            }),
          );
        if (kind === 'entry create')
          await time.create.execute(
            new CreateTimeEntryCommand(member, {
              projectId: p.projectId,
              taskId: p.taskId,
              workDate: '2026-12-07',
              durationMinutes: 15,
            }),
          );
        if (kind === 'timesheet submit')
          await time.submit.execute(
            new SubmitTimesheetCommand(pm, p.projectId, WEEK, true),
          );
        if (kind === 'member add')
          await new AddProjectMemberHandler(
            projects,
            resourceClock,
            uow,
            noop,
          ).execute(new AddProjectMemberCommand(pm, p.projectId, randomUUID()));
      } finally {
        release();
      }
      const result = await submitting;
      spy.mockRestore();
      if (kind === 'member add') {
        expect(result).toHaveProperty('value.status', 'submitted');
        expect((await project(p.projectId)).members).toHaveLength(2);
      } else {
        expect(result).toHaveProperty('error.code', 'PROJECT_NOT_READY');
        expect((await project(p.projectId)).status).toBe('active');
      }
    },
  );

  it('race SM edit versus approve settles the winning snapshot and permanently blocks later edits', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await seed();
      await submit.submit(pm, p.projectId);
      const requestId = randomUUID();
      const [edit, approve] = await Promise.allSettled([
        edits.change(sm, p.projectId, 1, p.entryId, 1, {
          durationMinutes: 120,
        }),
        decision(p.projectId, requestId),
      ]);
      expect(approve).toMatchObject({ status: 'fulfilled', value: 'applied' });
      const entry = (await entries.entry(p.entryId))!;
      expect(entry.durationMinutes).toBe(
        edit.status === 'fulfilled' ? 120 : 60,
      );
      expect(entry.approval?.approvedMinutes).toBe(entry.durationMinutes);
      expect(await budget.snapshot(p.projectId)).toMatchObject({
        consumedMinutes: entry.durationMinutes,
        reservedMinutes: 0,
      });
      await expect(
        edits.change(sm, p.projectId, 1, p.entryId, entry.version!, {}),
      ).rejects.toMatchObject({ code: 'PROJECT_COMPLETED' });
    }
  });
  it.each(['task create', 'entry create', 'timesheet submit', 'member add'])(
    'race submit wins after %s read active; conditional mutation rolls back',
    async (kind) => {
      const p = await seed();
      let release!: () => void, reached!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const ready = new Promise<void>((r) => {
        reached = r;
      });
      let paused = false;
      const pause = async () => {
        if (!paused) {
          paused = true;
          reached();
          await gate;
        }
      };
      let restore: () => void;
      if (kind === 'task create') {
        const original = projects.lockActiveForTask.bind(projects);
        const spy = jest
          .spyOn(projects, 'lockActiveForTask')
          .mockImplementation(async (...args) => {
            await pause();
            return original(...args);
          });
        restore = () => spy.mockRestore();
      } else if (kind === 'entry create') {
        const original = entries.createEntry.bind(entries);
        const spy = jest
          .spyOn(entries, 'createEntry')
          .mockImplementation(async (...args) => {
            await pause();
            return original(...args);
          });
        restore = () => spy.mockRestore();
      } else if (kind === 'timesheet submit') {
        const original = entries.saveSheet.bind(entries);
        const spy = jest
          .spyOn(entries, 'saveSheet')
          .mockImplementation(async (...args) => {
            await pause();
            return original(...args);
          });
        restore = () => spy.mockRestore();
      } else {
        const original = projects.save.bind(projects);
        const spy = jest
          .spyOn(projects, 'save')
          .mockImplementation(async (...args) => {
            if (args[0].status === 'active') await pause();
            return original(...args);
          });
        restore = () => spy.mockRestore();
      }
      const mutation =
        kind === 'task create'
          ? new CreateTaskHandler(
              projects,
              tasks,
              resourceClock,
              { next: randomUUID },
              uow,
              noop,
            ).execute(
              new CreateTaskCommand(pm, p.projectId, {
                typeId: TASK_TYPE_ID,
                title: 'Late task',
              }),
            )
          : kind === 'entry create'
            ? time.create.execute(
                new CreateTimeEntryCommand(member, {
                  projectId: p.projectId,
                  taskId: p.taskId,
                  workDate: '2026-12-07',
                  durationMinutes: 15,
                }),
              )
            : kind === 'timesheet submit'
              ? time.submit.execute(
                  new SubmitTimesheetCommand(pm, p.projectId, WEEK, true),
                )
              : new AddProjectMemberHandler(
                  projects,
                  resourceClock,
                  uow,
                  noop,
                ).execute(
                  new AddProjectMemberCommand(pm, p.projectId, randomUUID()),
                );
      const result = mutation.then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      await ready;
      try {
        await submit.submit(pm, p.projectId);
      } finally {
        release();
      }
      expect(await result).toHaveProperty('error.code', 'PROJECT_LOCKED');
      restore();
      expect((await project(p.projectId)).status).toBe('submitted');
      expect((await project(p.projectId)).members).toHaveLength(1);
      expect(
        await db()
          .collection('tasks')
          .countDocuments({ projectId: p.projectId }),
      ).toBe(1);
      expect(
        await db()
          .collection('time_entries')
          .countDocuments({ projectId: p.projectId }),
      ).toBe(1);
      expect((await entries.sheet(p.sheetId))?.status).toBe('approved');
    },
  );
  it.each(['approve', 'reserve'] as const)(
    'race stale SM review read versus %s rejects the conditional entry write',
    async (action) => {
      const p = await seed();
      await submit.submit(pm, p.projectId);
      const original = review.lockReview.bind(review);
      let release!: () => void, reached!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const ready = new Promise<void>((r) => {
        reached = r;
      });
      let paused = false;
      const spy = jest
        .spyOn(review, 'lockReview')
        .mockImplementation(async (...args) => {
          if (!paused) {
            paused = true;
            reached();
            await gate;
          }
          return original(...args);
        });
      const edit = edits
        .change(sm, p.projectId, 1, p.entryId, 1, { durationMinutes: 120 })
        .then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
      await ready;
      const requestId = randomUUID();
      try {
        if (action === 'approve') await decision(p.projectId, requestId);
        else await settlement.reserve(requestId, p.projectId);
      } finally {
        release();
      }
      expect(await edit).toHaveProperty('error');
      spy.mockRestore();
      expect((await entries.entry(p.entryId))?.durationMinutes).toBe(60);
      if (action === 'reserve') await decision(p.projectId, requestId);
      expect(await budget.snapshot(p.projectId)).toMatchObject({
        consumedMinutes: 60,
        reservedMinutes: 0,
      });
    },
  );
  it('race SM edit versus precheck reserves the final snapshot and rejects any edit after the hold', async () => {
    const p = await seed();
    await submit.submit(pm, p.projectId);
    const requestId = randomUUID();
    const [edit, reserve] = await Promise.allSettled([
      edits.change(sm, p.projectId, 1, p.entryId, 1, { durationMinutes: 120 }),
      settlement.reserve(requestId, p.projectId),
    ]);
    expect(reserve).toMatchObject({
      status: 'fulfilled',
      value: { allowed: true },
    });
    const entry = (await entries.entry(p.entryId))!;
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      reservedMinutes: edit.status === 'fulfilled' ? 60 : 0,
    });
    await expect(
      edits.change(sm, p.projectId, 1, p.entryId, entry.version!, {}),
    ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });
    await decision(p.projectId, requestId);
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: entry.durationMinutes,
      reservedMinutes: 0,
    });
  });

  it.each(['approved', 'rejected'] as const)(
    'a timesheet %s after the project was archived still applies',
    async (kind) => {
      const p = await seed();
      const week = '2026-12-07';
      const created = await time.create.execute(
        new CreateTimeEntryCommand(member, {
          projectId: p.projectId,
          taskId: p.taskId,
          workDate: week,
          durationMinutes: 30,
        }),
      );
      await time.submit.execute(
        new SubmitTimesheetCommand(pm, p.projectId, week, false),
      );
      const sheetId = (await entries.sheetForWeek(p.projectId, week))!.id;
      await new ArchiveProjectHandler(projects, resourceClock, uow).execute(
        new ArchiveProjectCommand(pm, p.projectId),
      );
      const requestId = randomUUID();
      if (kind === 'approved')
        await new ReserveBudgetHandler(entries, budget, clock, uow).execute(
          new ReserveBudgetCommand(requestId, sheetId, sm.userId),
        );
      const apply = new ApplyApprovalDecisionHandler(
        projects,
        tasks,
        resourceClock,
        noop,
        entries,
        clock,
        noopListViewProjector,
        undefined,
        budget,
      );
      expect(
        await uow.run(() =>
          apply.execute({
            subject: { type: 'timesheet', id: sheetId },
            requestId,
            decision: kind,
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        ),
      ).toBe('applied');
      expect((await entries.sheet(sheetId))!.status).toBe(kind);
      const entry = (await entries.entry(created.id))!;
      if (kind === 'approved') expect(entry.approval?.approvedMinutes).toBe(30);
      else expect(entry.approval).toBeFalsy();
      expect(await budget.snapshot(p.projectId)).toMatchObject({
        consumedMinutes: kind === 'approved' ? 90 : 60,
        reservedMinutes: 0,
      });
      expect((await project(p.projectId)).status).toBe('archived');
    },
  );

  it.each(['adds', 'moves'] as const)(
    'PS-D5 SM %s hours into an empty week, rejects; resubmit succeeds and approval settles them',
    async (kind) => {
      const p = await seed();
      const submitted = await submit.submit(pm, p.projectId);
      const week = '2026-12-07';
      if (kind === 'adds')
        await edits.add(sm, p.projectId, 1, submitted.version, {
          taskId: p.taskId,
          workDate: week,
          durationMinutes: 45,
        });
      else
        await edits.change(sm, p.projectId, 1, p.entryId, 1, {
          workDate: week,
          durationMinutes: 105,
        });
      await decision(p.projectId, randomUUID(), 'rejected', 'Revise');
      expect(await submit.readiness(pm, p.projectId)).toMatchObject({
        ready: true,
        reasons: [],
      });
      await submit.submit(pm, p.projectId);
      expect(await decision(p.projectId)).toBe('applied');
      expect(await budget.snapshot(p.projectId)).toMatchObject({
        consumedMinutes: 105,
        reservedMinutes: 0,
      });
      expect((await project(p.projectId)).status).toBe('completed');
    },
  );

  it('refuses submission by a project manager who is a senior manager', async () => {
    const p = await seed();
    await expect(
      submit.submit(
        { userId: pm.userId, permissions: new Set(['approvals:decide']) },
        p.projectId,
      ),
    ).rejects.toMatchObject({ code: 'SENIOR_MANAGER_NOT_ALLOWED' });
    expect((await project(p.projectId)).status).toBe('active');
    expect(events.submitted).not.toHaveBeenCalled();
  });

  it('ends the round when an approved decision cannot be settled, and ignores redelivery', async () => {
    const p = await seed(75);
    await submit.submit(pm, p.projectId);
    await edits.change(sm, p.projectId, 1, p.entryId, 1, {
      durationMinutes: 120,
    });
    const requestId = randomUUID();
    expect(await decision(p.projectId, requestId)).toBe('applied');
    expect(await project(p.projectId)).toMatchObject({
      status: 'active',
      decision: {
        decision: 'rejected',
        by: sm.userId,
        reasonCode: 'SETTLEMENT_FAILED',
        note: 'Hệ thống không thể quyết toán budget khi duyệt dự án (budget còn thiếu 45 phút); vui lòng điều chỉnh giờ và nộp lại.',
      },
    });
    expect(events.rejected).toHaveBeenCalledWith(
      expect.objectContaining({ reasonCode: 'SETTLEMENT_FAILED' }),
    );
    expect(
      (await submit.reviewEntries(sm, p.projectId, {})).project.decision,
    ).toMatchObject({ reasonCode: 'SETTLEMENT_FAILED' });
    expect((await project(p.projectId)).reservationRequestId).toBeUndefined();
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 60,
      reservedMinutes: 0,
    });
    expect((await entries.entry(p.entryId))?.approval?.approvedMinutes).toBe(
      60,
    );
    expect(await decision(p.projectId, requestId)).toBe('ignored');
    expect(events.rejected).toHaveBeenCalledTimes(1);
    expect(events.approved).not.toHaveBeenCalled();
  });

  it('SM add with an Idempotency-Key creates one entry across retries and parallel calls', async () => {
    const p = await seed();
    const other = await seed();
    const submitted = await submit.submit(pm, p.projectId);
    const otherSubmitted = await submit.submit(pm, other.projectId);
    const input = {
      taskId: p.taskId,
      workDate: '2026-12-07',
      durationMinutes: 30,
    };
    const key = randomUUID();
    const add = () =>
      edits.add(sm, p.projectId, 1, submitted.version, input, key);
    const [a, b] = await Promise.all([add(), add()]);
    expect(b.entry.id).toBe(a.entry.id);
    expect((await add()).entry.id).toBe(a.entry.id);
    expect(await review.entries(p.projectId)).toHaveLength(2);
    expect(events.entryChanged).toHaveBeenCalledTimes(1);
    await expect(
      edits.add(
        sm,
        other.projectId,
        1,
        otherSubmitted.version,
        { ...input, taskId: other.taskId },
        key,
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_USED' });
    await decision(p.projectId);
    expect((await add()).entry.id).toBe(a.entry.id);
  });

  it('review routes answer outsiders exactly like a missing project', async () => {
    const p = await seed();
    const outsider = actor();
    for (const id of [p.projectId, randomUUID()]) {
      for (const call of [
        () => submit.readiness(outsider, id),
        () => submit.submit(outsider, id),
        () => submit.reviewEntries(outsider, id, {}),
        () => edits.change(outsider, id, 1, p.entryId, 1, null),
        () =>
          edits.add(
            outsider,
            id,
            1,
            1,
            { taskId: p.taskId, workDate: WEEK, durationMinutes: 15 },
            randomUUID(),
          ),
      ])
        await expect(call()).rejects.toMatchObject({
          code: 'PROJECT_NOT_FOUND',
        });
    }
  });

  it('overBudget follows reserveBudget: an already overspent project with no extra hours passes', async () => {
    const p = await seed(30);
    await submit.submit(pm, p.projectId);
    expect(
      (await submit.reviewEntries(sm, p.projectId, {})).budget,
    ).toMatchObject({
      pendingSettlementDelta: 0,
      overBudget: false,
      shortfallMinutes: 0,
    });
    expect(await settlement.reserve(randomUUID(), p.projectId)).toEqual({
      allowed: true,
    });
  });

  it.each([
    ['auto-approved by the approval service', { auto: true, by: 'pm' }],
    ['decided by the submitter', { auto: false, by: 'pm' }],
    ['flagged automatic under another id', { auto: true, by: 'sm' }],
  ] as const)('never completes a project %s', async (_label, { auto, by }) => {
    const p = await seed();
    await submit.submit(pm, p.projectId);
    await edits.change(sm, p.projectId, 1, p.entryId, 1, {
      durationMinutes: 90,
    });
    const requestId = randomUUID();
    await settlement.reserve(requestId, p.projectId);
    const input = {
      subject: { type: 'project', id: p.projectId },
      requestId,
      decision: 'approved' as const,
      decidedBy: by === 'pm' ? pm.userId : sm.userId,
      occurredAt: NOW.toISOString(),
      auto,
    };
    expect(await settlement.decide(input)).toBe('applied');
    expect(await project(p.projectId)).toMatchObject({
      status: 'active',
      decision: {
        decision: 'rejected',
        by: 'system:project-review',
        reasonCode: 'SELF_APPROVAL_NOT_ALLOWED',
        note: expect.stringContaining('không được tự duyệt'),
      },
    });
    expect(await budget.snapshot(p.projectId)).toMatchObject({
      consumedMinutes: 60,
      reservedMinutes: 0,
    });
    expect((await budget.reservation(requestId))!.status).toBe('released');
    expect((await entries.entry(p.entryId))?.approval?.approvedMinutes).toBe(
      60,
    );
    expect(events.rejected).toHaveBeenCalledWith(
      expect.objectContaining({
        managerId: pm.userId,
        reasonCode: 'SELF_APPROVAL_NOT_ALLOWED',
      }),
    );
    expect(events.approved).not.toHaveBeenCalled();
    expect(await settlement.decide(input)).toBe('ignored');
  });

  it('review filters page correctly, bind the cursor and keep project-wide totals', async () => {
    const p = await seed();
    const submitted = await submit.submit(pm, p.projectId);
    const add = (workDate: string, durationMinutes: number) =>
      edits.add(sm, p.projectId, 1, submitted.version, {
        taskId: p.taskId,
        workDate,
        durationMinutes,
      });
    const a = await add('2026-12-07', 30);
    const b = await add('2026-12-08', 45);
    const gone = await add('2026-12-09', 15);
    await edits.change(sm, p.projectId, 1, gone.entry.id, 1, null);
    const query = (
      filter: Parameters<typeof submit.reviewEntries>[3],
      page: Parameters<typeof submit.reviewEntries>[2] = {},
    ) => submit.reviewEntries(sm, p.projectId, page, filter);
    const ids = (result: Awaited<ReturnType<typeof query>>) =>
      result.entries.items.map((entry) => entry.id);

    const filter = { userId: sm.userId, weekStart: '2026-12-07' };
    const first = await query(filter, { limit: 2 });
    expect(ids(first)).toEqual([gone.entry.id, b.entry.id]);
    expect(first.filteredTotals).toEqual({ totalMinutes: 75 });
    expect(first.totals.totalMinutes).toBe(135);
    const cursor = first.entries.pageInfo.nextCursor!;
    const second = await query(filter, { limit: 2, cursor });
    expect(ids(second)).toEqual([a.entry.id]);
    expect(second.entries.pageInfo.hasNext).toBe(false);
    for (const other of [
      {},
      { userId: sm.userId },
      { ...filter, includeDeleted: false },
      { ...filter, taskId: p.taskId },
    ])
      await expect(query(other, { limit: 2, cursor })).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Cursor filter hash does not match current filters',
      });

    expect(ids(await query({ ...filter, includeDeleted: false }))).toEqual([
      b.entry.id,
      a.entry.id,
    ]);
    expect(ids(await query({ userId: member.userId }))).toEqual([p.entryId]);
    expect(ids(await query({ taskId: randomUUID() }))).toEqual([]);
    expect((await query({ taskId: p.taskId })).filteredTotals).toEqual({
      totalMinutes: 135,
    });
    expect((await query({})).entries.items).toHaveLength(4);
    await expect(query({ weekStart: '2026-12-08' })).rejects.toMatchObject({
      code: 'INVALID_WEEK',
    });
  });
});
