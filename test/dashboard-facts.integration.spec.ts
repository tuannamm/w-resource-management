import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { createResourceTestIndexes } from './index-specs';
import { PROJECT_TYPE_ID, TASK_TYPE_ID } from './helpers/types';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { CqrsModule, EventBus } from '@nestjs/cqrs';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
} from '@lib-infrastructure/database';
import {
  CommandBus,
  CommandPublishModule,
  EventPublishModule,
  OUTBOX_COLLECTION,
} from '@lib-infrastructure/events';
import type { Connection } from 'mongoose';
import { ApplyApprovalDecisionHandler } from '../src/application/commands/apply-approval-decision.handler';
import {
  AddProjectMemberCommand,
  RemoveProjectMemberCommand,
} from '../src/application/commands/member.commands';
import {
  ArchiveProjectCommand,
  CreateProjectCommand,
  DeleteProjectCommand,
  RestoreProjectCommand,
  SetProjectManagerCommand,
  UpdateProjectCommand,
} from '../src/application/commands/project.commands';
import {
  AssignTaskCommand,
  ChangeTaskStatusCommand,
  CreateTaskCommand,
  DeleteTaskCommand,
  UpdateTaskCommand,
} from '../src/application/commands/task.commands';
import { DashboardSnapshotHandler } from '../src/application/dashboard/snapshot';
import {
  publishingBudget,
  publishingProjects,
  publishingTasks,
  publishingTimeTracking,
} from '../src/application/facts/publishing-repositories';
import {
  ProjectReviewEntryHandler,
  ProjectSubmissionHandler,
} from '../src/application/project-review/project-review.handlers';
import { ProjectSettlementHandler } from '../src/application/project-review/project-settlement.handler';
import { noopListViewProjector } from '../src/application/ports/list-views.ports';
import { makeHandlers } from '../src/application/time-tracking/handler-fixture';
import {
  CreateTimeEntryCommand,
  DeleteTimeEntryCommand,
  ReserveBudgetCommand,
  ReviewAddEntryCommand,
  ReviewDeleteEntryCommand,
  ReviewUpdateEntryCommand,
  SubmitTimesheetCommand,
  UpdateTimeEntryCommand,
} from '../src/application/time-tracking/time-tracking.commands';
import {
  CreateApprovalRequestCommand,
  UpdateParticipantsCommand,
} from '../src/infrastructure/commands';
import { RESOURCE_INTEGRATION_EVENTS } from '../src/infrastructure/events';
import { OutboxResourceFacts } from '../src/infrastructure/events/outbox-resource-facts';
import {
  ProjectReviewApprovedEvent,
  ProjectReviewEntryChangedEvent,
  ProjectSubmittedEvent,
  projectRejectedEvent,
} from '../src/infrastructure/events/project-review.events';
import { TimesheetSubmittedEvent } from '../src/infrastructure/events/timesheet-submitted.event';
import { MongoDashboardSnapshotReader } from '../src/infrastructure/persistence/mongoose/dashboard-snapshot.reader';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoProjectReviewRepository } from '../src/infrastructure/persistence/mongoose/project-review.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import { MongooseBudgetRepository } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-budget.repository';
import { MongooseProjectFactsAdapter } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-project-facts.adapter';
import { MongooseTimeTrackingRepository } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-time-tracking.repository';
import {
  NestAddProjectMemberHandler,
  NestArchiveProjectHandler,
  NestAssignTaskHandler,
  NestChangeTaskStatusHandler,
  NestCreateProjectHandler,
  NestCreateTaskHandler,
  NestDeleteProjectHandler,
  NestDeleteTaskHandler,
  NestRemoveProjectMemberHandler,
  NestRestoreProjectHandler,
  NestSetProjectManagerHandler,
  NestUpdateProjectHandler,
  NestUpdateTaskHandler,
} from '../src/presentation/cqrs/resource.handlers';

const NOW = new Date('2026-12-10T10:00:00.000Z');
const WEEK = '2026-11-30';
const actor = (permission?: string) => ({
  userId: randomUUID(),
  permissions: new Set(permission ? [permission] : []),
});
const admin = actor('projects:manage-all');
const pm = actor();
const member = actor();
const other = actor();
const sm = actor('approvals:decide');
const clock = { now: () => NOW, today: () => '2026-12-10' };
const iso = { now: () => NOW.toISOString() };
const ids = { next: () => randomUUID() };

let testing: TestingModule;
let connection: Connection;
let uow: UnitOfWork;
const originalEnv = { ...process.env };

type Emitted = { key: string; data: any; activity?: any };
async function emitted(run: () => Promise<unknown>): Promise<Emitted[]> {
  const outbox = connection.collection(OUTBOX_COLLECTION);
  await outbox.deleteMany({ kind: 'event' });
  await run();
  const rows = await outbox.find({ kind: 'event' }).sort({ seq: 1 }).toArray();
  return rows.map((row) => ({
    key: row.routingKey,
    data: row.envelope.data,
    activity: row.envelope.activity,
  }));
}
const keys = (events: Emitted[]) => events.map((event) => event.key).sort();
const only = (events: Emitted[], key: string) => {
  const found = events.filter((event) => event.key === key);
  expect(found).toHaveLength(1);
  return found[0];
};
/** Runs the mutation in an outer transaction that aborts afterwards. */
const aborted = (run: () => Promise<unknown>) =>
  emitted(() =>
    expect(
      uow.run(async () => {
        await run();
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort'),
  );

let projects: MongoProjectRepository;
let h: any;
let timeEntries: MongooseTimeTrackingRepository;
let time: ReturnType<typeof makeHandlers>;
let decisions: ApplyApprovalDecisionHandler;
let submission: ProjectSubmissionHandler;
let reviewEdits: ProjectReviewEntryHandler;
let settlement: ProjectSettlementHandler;
let approvalStatus: 'rejected' | 'pending' = 'rejected';

beforeAll(async () => {
  const uri = new URL(requireTestEnv('W1_MONGO_URI'));
  uri.pathname = `/dashboard_facts_${randomUUID().replaceAll('-', '')}`;
  Object.assign(process.env, {
    MONGODB_URI: uri.toString(),
    SERVICE_NAME: 'w-resource-management',
    RABBITMQ_URI: requireTestEnv('RESOURCE_INTEGRATION_RABBITMQ_URI'),
    RABBITMQ_QUEUE: 'dashboard-facts-it',
  });
  testing = await Test.createTestingModule({
    imports: [
      CqrsModule.forRoot(),
      DatabaseModule,
      EventPublishModule.forRoot({ relay: { intervalMs: 600_000 } }),
      EventPublishModule.forFeature(RESOURCE_INTEGRATION_EVENTS),
      CommandPublishModule.forFeature([
        CreateApprovalRequestCommand,
        UpdateParticipantsCommand,
      ]),
    ],
  }).compile();
  await testing.init();
  connection = testing.get(getDatabaseConnectionToken());
  uow = testing.get(UnitOfWork);
  const bus = testing.get(EventBus);
  const commandBus = testing.get(CommandBus);
  const facts = new OutboxResourceFacts(bus, connection, uow);

  const rawProjects = new MongoProjectRepository(connection, uow);
  const rawTasks = new MongoTaskRepository(connection, uow);
  const rawEntries = new MongooseTimeTrackingRepository(connection, uow);
  const rawBudget = new MongooseBudgetRepository(connection, uow);
  await createResourceTestIndexes(connection);
  projects = publishingProjects(rawProjects, facts);
  const tasks = publishingTasks(rawTasks, facts);
  const entries = publishingTimeTracking(rawEntries, facts);
  timeEntries = entries;
  const budget = publishingBudget(rawBudget, facts);
  const review = new MongoProjectReviewRepository(connection, uow);
  const projectFacts = new MongooseProjectFactsAdapter(connection);

  h = {
    createProject: new NestCreateProjectHandler(
      projects,
      iso,
      ids,
      uow,
      noopListViewProjector,
    ),
    updateProject: new NestUpdateProjectHandler(
      projects,
      iso,
      uow,
      noopListViewProjector,
    ),
    archive: new NestArchiveProjectHandler(
      projects,
      iso,
      uow,
      noopListViewProjector,
    ),
    restore: new NestRestoreProjectHandler(
      projects,
      iso,
      uow,
      noopListViewProjector,
    ),
    deleteProject: new NestDeleteProjectHandler(
      projects,
      iso,
      uow,
      noopListViewProjector,
    ),
    setManager: new NestSetProjectManagerHandler(
      projects,
      iso,
      uow,
      bus,
      commandBus,
      noopListViewProjector,
    ),
    addMember: new NestAddProjectMemberHandler(
      projects,
      iso,
      uow,
      bus,
      noopListViewProjector,
    ),
    removeMember: new NestRemoveProjectMemberHandler(
      projects,
      tasks,
      iso,
      uow,
      noopListViewProjector,
    ),
    createTask: new NestCreateTaskHandler(
      projects,
      tasks,
      iso,
      ids,
      uow,
      bus,
      noopListViewProjector,
    ),
    updateTask: new NestUpdateTaskHandler(
      projects,
      tasks,
      iso,
      uow,
      noopListViewProjector,
    ),
    status: new NestChangeTaskStatusHandler(
      projects,
      tasks,
      iso,
      uow,
      bus,
      commandBus,
      noopListViewProjector,
    ),
    assign: new NestAssignTaskHandler(
      projects,
      tasks,
      iso,
      uow,
      bus,
      noopListViewProjector,
    ),
    deleteTask: new NestDeleteTaskHandler(
      projects,
      tasks,
      iso,
      uow,
      noopListViewProjector,
    ),
  };
  const reviewEvents = {
    submitted: async (data: any) => {
      await bus.publish(new ProjectSubmittedEvent(data));
    },
    approved: async (data: any) => {
      await bus.publish(new ProjectReviewApprovedEvent(data));
    },
    rejected: async (data: any) => {
      await bus.publish(projectRejectedEvent(data));
    },
    entryChanged: async (data: any) => {
      await bus.publish(new ProjectReviewEntryChangedEvent(data));
    },
  };
  time = makeHandlers(entries, projectFacts, clock, ids, budget, {
    uow,
    revisions: projects,
    events: {
      publish: async (data) => {
        await bus.publish(new TimesheetSubmittedEvent(data));
      },
    },
    approvalStatus: { status: async () => approvalStatus },
  });
  submission = new ProjectSubmissionHandler(
    projects,
    review,
    clock,
    uow,
    reviewEvents,
    noopListViewProjector,
    budget,
  );
  reviewEdits = new ProjectReviewEntryHandler(
    projects,
    review,
    entries,
    projectFacts,
    clock,
    ids,
    uow,
    reviewEvents,
    budget,
  );
  settlement = new ProjectSettlementHandler(
    projects,
    review,
    entries,
    budget,
    clock,
    uow,
    reviewEvents,
    noopListViewProjector,
  );
  decisions = new ApplyApprovalDecisionHandler(
    projects,
    tasks,
    iso,
    { publish: () => undefined },
    entries,
    clock,
    noopListViewProjector,
    undefined,
    budget,
  );
});

afterAll(async () => {
  try {
    await connection?.dropDatabase();
  } finally {
    await testing?.close();
    process.env = originalEnv;
  }
});

beforeEach(async () => {
  approvalStatus = 'rejected';
  for (const name of [
    'projects',
    'tasks',
    'task_counters',
    'time_entries',
    'timesheets',
    'budget_reservations',
  ])
    await connection.collection(name).deleteMany({});
});

async function newProject(budgetHours = 10) {
  const view = await h.createProject.execute(
    new CreateProjectCommand(admin, {
      typeId: PROJECT_TYPE_ID,
      key: `D${randomUUID().slice(0, 6)}`,
      name: 'Dash',
      managerId: pm.userId,
      budgetHours,
    }),
  );
  await h.addMember.execute(
    new AddProjectMemberCommand(pm, view.id, member.userId),
  );
  return view.id as string;
}
const newTask = async (projectId: string, assigneeId?: string) =>
  (
    await h.createTask.execute(
      new CreateTaskCommand(pm, projectId, {
        typeId: TASK_TYPE_ID,
        title: 'Build',
        ...(assigneeId ? { assigneeId } : {}),
      }),
    )
  ).id as string;
const logTime = async (projectId: string, taskId: string, minutes = 60) =>
  (await time.create.execute(
    new CreateTimeEntryCommand(member, {
      projectId,
      taskId,
      workDate: WEEK,
      durationMinutes: minutes,
    }),
  )) as { id: string };
const sheetId = async (projectId: string) =>
  (await connection.collection('timesheets').findOne({ projectId }))!
    ._id as unknown as string;
const decide = (id: string, requestId: string, decision: any) =>
  uow.run(() =>
    decisions.execute({
      subject: { type: 'timesheet', id },
      requestId,
      decision,
      decidedBy: sm.userId,
      occurredAt: NOW.toISOString(),
    }),
  );

it('emits one project fact per project mutation, none on rollback or conflict', async () => {
  let id = '';
  const created = await emitted(async () => {
    id = (
      await h.createProject.execute(
        new CreateProjectCommand(admin, {
          typeId: PROJECT_TYPE_ID,
          key: 'DASH',
          name: 'Dash',
          managerId: pm.userId,
          budgetHours: 10,
        }),
      )
    ).id;
  });
  expect(keys(created)).toEqual(['project.created']);
  const row = {
    typeId: PROJECT_TYPE_ID,
    projectId: id,
    projectName: 'Dash',
    key: 'DASH',
    status: 'active',
    managerId: pm.userId,
    memberIds: [],
    budgetMinutes: 600,
    submittedAt: null,
    entityVersion: 1,
  };
  expect(created[0].data).toEqual(row);
  expect(created[0].activity).toEqual({
    target: { type: 'project', id, label: 'Dash' },
    scope: { projectId: id, label: 'Dash' },
  });

  const updated = await emitted(() =>
    h.updateProject.execute(
      new UpdateProjectCommand(pm, id, { name: 'Dash 2' }),
    ),
  );
  expect(updated.map((e) => [e.key, e.data])).toEqual([
    ['project.updated', { ...row, projectName: 'Dash 2', entityVersion: 2 }],
  ]);

  const added = await emitted(() =>
    h.addMember.execute(new AddProjectMemberCommand(pm, id, member.userId)),
  );
  expect(keys(added)).toEqual(['project.member_added']);
  expect(added[0].data).toMatchObject({
    userId: member.userId,
    memberIds: [member.userId],
    entityVersion: 3,
  });

  const removed = await emitted(() =>
    h.removeMember.execute(
      new RemoveProjectMemberCommand(pm, id, member.userId),
    ),
  );
  expect(keys(removed)).toEqual(['project.member_removed']);
  expect(removed[0].data).toMatchObject({
    userId: member.userId,
    memberIds: [],
    entityVersion: 4,
  });

  const managed = await emitted(() =>
    h.setManager.execute(new SetProjectManagerCommand(admin, id, other.userId)),
  );
  expect(keys(managed)).toEqual(['project.manager_changed']);
  expect(managed[0].data).toMatchObject({
    managerId: other.userId,
    previousManagerId: pm.userId,
    memberIds: [pm.userId],
    entityVersion: 5,
  });

  expect(
    await aborted(() =>
      h.archive.execute(new ArchiveProjectCommand(admin, id)),
    ),
  ).toEqual([]);
  expect(
    await emitted(() =>
      expect(
        h.updateProject.execute(
          new UpdateProjectCommand(admin, id, { name: 'x', version: 1 }),
        ),
      ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' }),
    ),
  ).toEqual([]);

  const archived = await emitted(() =>
    h.archive.execute(new ArchiveProjectCommand(admin, id)),
  );
  expect(archived.map((e) => [e.key, e.data.status])).toEqual([
    ['project.archived', 'archived'],
  ]);
  const restored = await emitted(() =>
    h.restore.execute(new RestoreProjectCommand(admin, id)),
  );
  expect(restored.map((e) => [e.key, e.data.status])).toEqual([
    ['project.restored', 'active'],
  ]);
  await h.archive.execute(new ArchiveProjectCommand(admin, id));
  const deleted = await emitted(() =>
    h.deleteProject.execute(new DeleteProjectCommand(admin, id)),
  );
  expect(deleted.map((e) => [e.key, e.data.entityVersion])).toEqual([
    ['project.deleted', 9],
  ]);
});

it('emits task facts for every task path including bulk reassignment and approval', async () => {
  const projectId = await newProject();
  let taskId = '';
  const created = await emitted(async () => {
    taskId = await newTask(projectId);
  });
  expect(created.map((e) => [e.key, e.data])).toEqual([
    [
      'task.created',
      {
        schemaVersion: null,
        customFields: {},
        typeId: TASK_TYPE_ID,
        taskId,
        projectId,
        status: 'todo',
        assigneeId: null,
        entityVersion: 1,
      },
    ],
  ]);
  expect(created[0].activity.target).toMatchObject({
    type: 'task',
    id: taskId,
    label: expect.stringContaining('-1 Build'),
  });
  expect(keys(await emitted(() => newTask(projectId, member.userId)))).toEqual([
    'task.assigned',
    'task.created',
  ]);

  const assigned = await emitted(() =>
    h.assign.execute(new AssignTaskCommand(pm, taskId, member.userId)),
  );
  expect(keys(assigned)).toEqual(['task.assigned']);
  expect(assigned[0].data).toMatchObject({ status: 'todo', entityVersion: 2 });

  const unassigned = await emitted(() =>
    h.assign.execute(new AssignTaskCommand(pm, taskId, null)),
  );
  expect(unassigned.map((e) => [e.key, e.data])).toEqual([
    [
      'task.assignee_changed',
      {
        typeId: TASK_TYPE_ID,
        taskId,
        projectId,
        status: 'todo',
        assigneeId: null,
        previousAssigneeId: member.userId,
        entityVersion: 3,
      },
    ],
  ]);

  expect(
    await emitted(() =>
      h.updateTask.execute(
        new UpdateTaskCommand(pm, taskId, { title: 'Renamed' }),
      ),
    ),
  ).toEqual([]);

  expect(
    await aborted(() =>
      h.status.execute(new ChangeTaskStatusCommand(pm, taskId, 'in_progress')),
    ),
  ).toEqual([]);
  const started = await emitted(() =>
    h.status.execute(new ChangeTaskStatusCommand(pm, taskId, 'in_progress')),
  );
  expect(started.map((e) => [e.key, e.data])).toEqual([
    [
      'task.status_changed',
      {
        typeId: TASK_TYPE_ID,
        taskId,
        projectId,
        status: 'in_progress',
        from: 'todo',
        to: 'in_progress',
        assigneeId: null,
        entityVersion: 5,
      },
    ],
  ]);
  expect(
    keys(
      await emitted(() =>
        h.status.execute(new ChangeTaskStatusCommand(pm, taskId, 'in_review')),
      ),
    ),
  ).toEqual(['task.review_requested', 'task.status_changed']);
  const approved = await emitted(() =>
    uow.run(() =>
      decisions.execute({
        subject: { type: 'task', id: taskId },
        requestId: randomUUID(),
        decision: 'approved',
        decidedBy: sm.userId,
        occurredAt: NOW.toISOString(),
      }),
    ),
  );
  expect(keys(approved)).toEqual(['task.status_changed']);
  expect(approved[0].data).toMatchObject({ from: 'in_review', to: 'done' });

  // member still owns the second task: removal moves it to the manager.
  const moved = await emitted(() =>
    h.removeMember.execute(
      new RemoveProjectMemberCommand(pm, projectId, member.userId, pm.userId),
    ),
  );
  expect(keys(moved)).toEqual([
    'project.member_removed',
    'task.assignee_changed',
  ]);
  expect(only(moved, 'task.assignee_changed').data).toMatchObject({
    assigneeId: pm.userId,
    previousAssigneeId: member.userId,
    status: 'todo',
    entityVersion: 2,
  });

  const deleted = await emitted(() =>
    h.deleteTask.execute(new DeleteTaskCommand(pm, taskId)),
  );
  expect(deleted.map((e) => [e.key, e.data.entityVersion])).toEqual([
    ['task.deleted', 8],
  ]);
});

it('emits entry, timesheet and budget facts for member, review and decision paths', async () => {
  const projectId = await newProject();
  const taskId = await newTask(projectId);
  expect(await aborted(() => logTime(projectId, taskId))).toEqual([]);

  let entryId = '';
  const created = await emitted(async () => {
    entryId = (await logTime(projectId, taskId)).id;
  });
  const values = {
    taskId,
    userId: member.userId,
    workDate: WEEK,
    weekStart: WEEK,
    minutes: 60,
  };
  expect(created.map((e) => [e.key, e.data])).toEqual([
    [
      'time_entry.created',
      {
        entryId,
        projectId,
        ...values,
        approvedMinutes: null,
        previous: null,
        entityVersion: 1,
      },
    ],
  ]);
  expect(created[0].activity.target.label).toMatch(
    /^1 giờ ngày 30\/11\/2026 · .+-1 Build$/,
  );

  const updated = await emitted(() =>
    time.update.execute(
      new UpdateTimeEntryCommand(member, entryId, { durationMinutes: 90 }),
    ),
  );
  expect(updated.map((e) => [e.key, e.data])).toEqual([
    [
      'time_entry.updated',
      {
        entryId,
        projectId,
        ...values,
        minutes: 90,
        approvedMinutes: null,
        previous: values,
        entityVersion: 2,
      },
    ],
  ]);

  const doomed = (await logTime(projectId, taskId, 15)).id;
  const removed = await emitted(() =>
    time.delete.execute(new DeleteTimeEntryCommand(member, doomed)),
  );
  expect(removed.map((e) => [e.key, e.data])).toEqual([
    [
      'time_entry.deleted',
      {
        entryId: doomed,
        projectId,
        ...values,
        minutes: 0,
        approvedMinutes: null,
        previous: { ...values, minutes: 15 },
        entityVersion: 2,
      },
    ],
  ]);

  const submitted = await emitted(() =>
    time.submit.execute(new SubmitTimesheetCommand(pm, projectId, WEEK)),
  );
  expect(keys(submitted)).toEqual(['timesheet.submitted']);
  const sheet = await sheetId(projectId);
  expect(submitted[0].data.entityVersion).toBe(1);

  let added = '';
  const smAdded = await emitted(async () => {
    added = (
      await time.reviewAdd.execute(
        new ReviewAddEntryCommand(sm, sheet, {
          taskId,
          workDate: WEEK,
          durationMinutes: 30,
        }),
      )
    ).entry.id;
  });
  expect(keys(smAdded)).toEqual(['time_entry.created']);
  expect(
    keys(
      await emitted(() =>
        time.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, sheet, entryId, {
            durationMinutes: 120,
          }),
        ),
      ),
    ),
  ).toEqual(['time_entry.updated']);
  const smDeleted = await emitted(() =>
    time.reviewDelete.execute(new ReviewDeleteEntryCommand(sm, sheet, added)),
  );
  expect(smDeleted.map((e) => [e.key, e.data.minutes])).toEqual([
    ['time_entry.deleted', 0],
  ]);

  const requestId = randomUUID();
  const held = await emitted(() =>
    time.reserve.execute(new ReserveBudgetCommand(requestId, sheet, sm.userId)),
  );
  expect(held.map((e) => [e.key, e.data, e.activity])).toEqual([
    [
      'project.budget_changed',
      {
        projectId,
        budgetMinutes: 600,
        consumedMinutes: 0,
        reservedMinutes: 120,
        budgetSeq: 1,
      },
      undefined,
    ],
  ]);

  expect(await aborted(() => decide(sheet, requestId, 'approved'))).toEqual([]);
  const approved = await emitted(() => decide(sheet, requestId, 'approved'));
  expect(keys(approved)).toEqual([
    'project.budget_changed',
    'time_entry.deleted',
    'time_entry.updated',
    'timesheet.approved',
  ]);
  expect(only(approved, 'project.budget_changed').data).toMatchObject({
    consumedMinutes: 120,
    reservedMinutes: 0,
    budgetSeq: 2,
  });
  const stamped = only(approved, 'time_entry.updated');
  expect(stamped.data).toMatchObject({
    entryId,
    minutes: 120,
    approvedMinutes: 120,
  });
  expect(stamped.activity).toBeUndefined();
  expect(only(approved, 'time_entry.deleted').data).toMatchObject({
    entryId: added,
    approvedMinutes: 0,
  });
  expect(only(approved, 'timesheet.approved').data).toEqual({
    timesheetId: sheet,
    projectId,
    weekStart: WEEK,
    status: 'approved',
    entityVersion: expect.any(Number),
  });
});

it('emits budget release on rejection and cleanup, and commit without hold', async () => {
  const projectId = await newProject();
  const taskId = await newTask(projectId);
  await logTime(projectId, taskId);
  await time.submit.execute(new SubmitTimesheetCommand(pm, projectId, WEEK));
  const sheet = await sheetId(projectId);

  const first = randomUUID();
  await time.reserve.execute(new ReserveBudgetCommand(first, sheet, sm.userId));
  await connection
    .collection('budget_reservations')
    .updateMany({}, { $set: { expiresAt: new Date(0) } });
  const swept = await emitted(() => time.release.execute());
  expect(swept.map((e) => [e.key, e.data.reservedMinutes])).toEqual([
    ['project.budget_changed', 0],
  ]);

  const second = randomUUID();
  await time.reserve.execute(
    new ReserveBudgetCommand(second, sheet, sm.userId),
  );
  const rejected = await emitted(() => decide(sheet, second, 'rejected'));
  expect(keys(rejected)).toEqual([
    'project.budget_changed',
    'timesheet.rejected',
  ]);
  expect(only(rejected, 'timesheet.rejected').data.status).toBe('rejected');

  await time.submit.execute(new SubmitTimesheetCommand(pm, projectId, WEEK));
  const unheld = await emitted(() => decide(sheet, randomUUID(), 'approved'));
  expect(keys(unheld)).toEqual([
    'project.budget_changed',
    'time_entry.updated',
    'timesheet.approved',
  ]);
  expect(only(unheld, 'project.budget_changed').data.consumedMinutes).toBe(60);
});

it('emits facts through project submit, review edits and settlement', async () => {
  const projectId = await newProject();
  const taskId = await newTask(projectId, member.userId);
  await h.status.execute(
    new ChangeTaskStatusCommand(pm, taskId, 'in_progress'),
  );
  await h.status.execute(new ChangeTaskStatusCommand(pm, taskId, 'in_review'));
  await uow.run(() =>
    decisions.execute({
      subject: { type: 'task', id: taskId },
      requestId: randomUUID(),
      decision: 'approved',
      decidedBy: sm.userId,
      occurredAt: NOW.toISOString(),
    }),
  );
  const entryId = (await logTime(projectId, taskId)).id;
  await time.submit.execute(new SubmitTimesheetCommand(pm, projectId, WEEK));
  await decide(await sheetId(projectId), randomUUID(), 'approved');

  const submitted = await emitted(() => submission.submit(pm, projectId));
  expect(keys(submitted)).toEqual(['project.submitted']);
  expect(submitted[0].data).toMatchObject({
    status: 'submitted',
    submittedAt: NOW.toISOString(),
    entityVersion: expect.any(Number),
    memberIds: [member.userId],
  });

  const edit = await emitted(() =>
    reviewEdits.change(sm, projectId, 1, entryId, 2, { durationMinutes: 90 }),
  );
  expect(keys(edit)).toEqual([
    'project.review_entry_changed',
    'time_entry.updated',
  ]);

  const requestId = randomUUID();
  expect(
    keys(await emitted(() => settlement.reserve(requestId, projectId))),
  ).toEqual(['project.budget_changed']);
  const approve = () =>
    settlement.decide({
      subject: { type: 'project', id: projectId },
      requestId,
      decision: 'approved',
      decidedBy: sm.userId,
      occurredAt: NOW.toISOString(),
    });
  expect(await aborted(approve)).toEqual([]);
  const settled = await emitted(approve);
  expect(keys(settled)).toEqual([
    'project.budget_changed',
    'project.review_approved',
    'time_entry.updated',
  ]);
  expect(only(settled, 'time_entry.updated').data).toMatchObject({
    minutes: 90,
    approvedMinutes: 90,
    entityVersion: 4,
  });
  expect(only(settled, 'project.review_approved').data).toMatchObject({
    status: 'completed',
    entityVersion: expect.any(Number),
  });
});

// SETTLEMENT_ENTRIES=20000 measures the large-project case.
const SETTLEMENT_ENTRIES = Number(process.env.SETTLEMENT_ENTRIES) || 3000;

it(`settles ${SETTLEMENT_ENTRIES} entries in bulk with the exact facts, all or nothing`, async () => {
  const projectId = await newProject(10_000);
  const taskId = await newTask(projectId);
  const db = connection.db!;
  await db
    .collection<any>('tasks')
    .updateOne({ _id: taskId }, { $set: { status: 'done' } });
  await submission.submit(pm, projectId);
  // Every 10th row is a reviewer tombstone, every 7th already approved.
  const rows = Array.from({ length: SETTLEMENT_ENTRIES }, (_, i) => ({
    _id: `bulk-${String(i).padStart(6, '0')}`,
    projectId,
    taskId,
    userId: member.userId,
    createdBy: member.userId,
    workDate: WEEK,
    weekStart: WEEK,
    durationMinutes: 15,
    billable: false,
    createdAt: NOW,
    updatedAt: NOW,
    version: 2,
    approval:
      i % 7 === 0
        ? { approvedAt: NOW, approvedBy: sm.userId, approvedMinutes: 15 }
        : null,
    ...(i % 10 === 0 ? { deletedAt: NOW, deletedBy: sm.userId } : {}),
  }));
  await db.collection<any>('time_entries').insertMany(rows);
  const outbox = db.collection(OUTBOX_COLLECTION);
  const unstamped = () =>
    db.collection('time_entries').countDocuments({ version: 2 });
  const requestId = randomUUID();
  const approve = () =>
    settlement.decide({
      subject: { type: 'project', id: projectId },
      requestId,
      decision: 'approved',
      decidedBy: sm.userId,
      occurredAt: NOW.toISOString(),
    });

  // One stale version fails the whole batch.
  const stale = (await timeEntries.entries({
    projectId,
    from: WEEK,
    to: WEEK,
  }))!.slice(0, 2);
  expect(
    await emitted(() =>
      expect(
        uow.run(() =>
          timeEntries.updateEntries(
            stale.map((entry, i) => ({
              entry: entry.approve(sm.userId, NOW, NOW),
              expectedVersion: i ? 9 : 2,
            })),
          ),
        ),
      ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' }),
    ),
  ).toEqual([]);
  expect(await aborted(approve)).toEqual([]);
  expect(await unstamped()).toBe(SETTLEMENT_ENTRIES);

  await outbox.deleteMany({});
  const started = Date.now();
  expect(await approve()).toBe('applied');
  process.stdout.write(
    `settlement of ${SETTLEMENT_ENTRIES} entries: ${Date.now() - started} ms\n`,
  );

  expect(await unstamped()).toBe(0);
  const published = await outbox
    .find({ kind: 'event' })
    .sort({ seq: 1 })
    .toArray();
  const facts = published.filter((row) =>
    row.routingKey.startsWith('time_entry.'),
  );
  expect(facts).toHaveLength(SETTLEMENT_ENTRIES);
  expect(
    published
      .map((row) => row.routingKey)
      .filter((key) => !key.startsWith('time_entry.'))
      .sort(),
  ).toEqual([
    'project.budget_changed',
    'project.budget_changed',
    'project.review_approved',
  ]);
  const byId = new Map(facts.map((row) => [row.envelope.data.entryId, row]));
  for (const row of rows) {
    const gone = 'deletedAt' in row;
    const fact = byId.get(row._id)!;
    const values = {
      taskId,
      userId: member.userId,
      workDate: WEEK,
      weekStart: WEEK,
      minutes: gone ? 0 : 15,
    };
    expect(fact.routingKey).toBe(
      gone ? 'time_entry.deleted' : 'time_entry.updated',
    );
    expect(fact.envelope.data).toEqual({
      entryId: row._id,
      projectId,
      ...values,
      approvedMinutes: gone ? 0 : 15,
      previous: values,
      entityVersion: 3,
    });
    expect(fact.envelope).not.toHaveProperty('activity');
  }
  const live = rows.filter((row) => !('deletedAt' in row));
  const settled =
    live.length * 15 - rows.filter((row) => row.approval).length * 15;
  expect(
    await db.collection<any>('projects').findOne({ _id: projectId }),
  ).toMatchObject({ status: 'completed', consumedMinutes: settled });
}, 180_000);

it('pages every snapshot kind without gaps or duplicates and refuses other callers', async () => {
  const projectIds = [
    await newProject(),
    await newProject(),
    await newProject(),
  ];
  const taskIds = [
    await newTask(projectIds[0], member.userId),
    await newTask(projectIds[0]),
    await newTask(projectIds[1]),
  ];
  await h.deleteTask.execute(new DeleteTaskCommand(pm, taskIds[1]));
  const db = connection.db!;
  const entry = (_id: string, workDate: string, extra: object = {}) => ({
    _id,
    projectId: projectIds[0],
    taskId: taskIds[0],
    userId: member.userId,
    workDate,
    weekStart: workDate,
    durationMinutes: 30,
    version: 2,
    ...extra,
  });
  await db.collection<any>('time_entries').insertMany([
    entry('e-old', '2026-09-13'),
    entry('e-b', '2026-09-14'),
    entry('e-a', '2026-09-14'),
    entry('e-c', '2026-12-07', {
      deletedAt: NOW,
      approval: { approvedMinutes: 15 },
    }),
    entry('e-d', '2026-12-13'),
    entry('e-future', '2026-12-14'),
  ]);
  await db.collection<any>('timesheets').insertMany(
    [
      ['s-1', '2026-09-14'],
      ['s-2', '2026-12-07'],
      ['s-3', '2026-12-14'],
    ].map(([_id, weekStart]) => ({
      _id,
      projectId: projectIds[0],
      weekStart,
      status: 'draft',
      version: 0,
    })),
  );
  const snapshot = new DashboardSnapshotHandler(
    new MongoDashboardSnapshotReader(connection),
    clock,
    new Set(['system:w-dashboard']),
  );
  const walk = async (kind: any) => {
    const items: any[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await snapshot.execute('system:w-dashboard', {
        kind,
        cursor,
        limit: 2,
      });
      expect(page.asOf).toBe(NOW.toISOString());
      expect(page.items.length).toBeLessThanOrEqual(2);
      expect(page.pageInfo).toEqual({
        limit: 2,
        hasNext: page.pageInfo.nextCursor !== null,
        hasPrev: false,
        nextCursor: page.pageInfo.nextCursor,
        prevCursor: null,
      });
      items.push(...page.items);
      cursor = page.pageInfo.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBeGreaterThan(1);
    return items;
  };

  const projectRows = await walk('projects');
  expect(projectRows.map((p) => p.projectId)).toEqual([...projectIds].sort());
  expect(projectRows[0]).toMatchObject({
    memberIds: [member.userId],
    budgetMinutes: 600,
    consumedMinutes: 0,
    reservedMinutes: 0,
    submittedAt: null,
    entityVersion: 2,
    budgetSeq: 0,
    deleted: false,
  });
  const taskRows = await walk('tasks');
  expect(taskRows.map((t) => t.taskId)).toEqual([...taskIds].sort());
  expect(taskRows.find((t) => t.taskId === taskIds[1])).toMatchObject({
    deleted: true,
    deletedAt: NOW.toISOString(),
    entityVersion: 2,
  });
  expect(taskRows.find((t) => t.taskId === taskIds[0])).toMatchObject({
    deleted: false,
    projectStatus: 'active',
  });
  expect(taskRows.find((t) => t.taskId === taskIds[0])).not.toHaveProperty(
    'deletedAt',
  );
  expect(projectRows[0]).not.toHaveProperty('deletedAt');
  const tasksOfProjects = async () => {
    const { items } = await snapshot.execute('system:w-dashboard', {
      kind: 'tasks',
    });
    return Object.fromEntries(
      (items as any[]).map((t) => [t.taskId, [t.deleted, t.projectStatus]]),
    );
  };
  await h.archive.execute(new ArchiveProjectCommand(admin, projectIds[1]));
  expect((await tasksOfProjects())[taskIds[2]]).toEqual([false, 'archived']);
  await h.deleteProject.execute(new DeleteProjectCommand(admin, projectIds[1]));
  expect((await tasksOfProjects())[taskIds[2]]).toEqual([true, 'archived']);

  // A task keeps its own deletion time; otherwise it takes the project's.
  const projectDeletedAt = '2026-12-09T08:00:00.000Z';
  await connection
    .collection('projects')
    .updateOne(
      { _id: projectIds[1] as never },
      { $set: { deletedAt: new Date(projectDeletedAt) } },
    );
  const own = await newTask(projectIds[0]);
  await h.deleteTask.execute(new DeleteTaskCommand(pm, own));
  const deletedAt = async (kind: 'projects' | 'tasks', id: string) =>
    (
      (await snapshot.execute('system:w-dashboard', { kind })).items as any[]
    ).find((item) => (item.taskId ?? item.projectId) === id);
  expect(await deletedAt('projects', projectIds[1])).toMatchObject({
    deleted: true,
    deletedAt: projectDeletedAt,
  });
  expect(await deletedAt('tasks', taskIds[2])).toMatchObject({
    deleted: true,
    deletedAt: projectDeletedAt,
  });
  await connection
    .collection('tasks')
    .updateOne(
      { _id: taskIds[2] as never },
      { $set: { deletedAt: new Date('2026-12-01T00:00:00.000Z') } },
    );
  expect(await deletedAt('tasks', taskIds[2])).toMatchObject({
    deletedAt: '2026-12-01T00:00:00.000Z',
  });
  const entryRows = await walk('timeEntries');
  expect(entryRows.map((e) => e.entryId)).toEqual(['e-a', 'e-b', 'e-c', 'e-d']);
  expect(entryRows[2]).toMatchObject({
    deleted: true,
    deletedAt: NOW.toISOString(),
    minutes: 0,
    approvedMinutes: 15,
    entityVersion: 2,
  });
  expect(
    (await walk('timesheets')).map((s) => [s.timesheetId, s.hasEntries]),
  ).toEqual([
    ['s-1', true],
    // Only a soft-deleted entry is left in this week.
    ['s-2', false],
    ['s-3', true],
  ]);

  // Default limit, single page.
  expect(
    (await snapshot.execute('system:w-dashboard', { kind: 'projects' }))
      .pageInfo,
  ).toEqual({
    limit: 100,
    hasNext: false,
    hasPrev: false,
    nextCursor: null,
    prevCursor: null,
  });

  await expect(
    snapshot.execute(member.userId, { kind: 'projects' }),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(
    snapshot.execute('system:w-dashboard', {
      kind: 'timeEntries',
      cursor: 'nope',
    }),
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
});
