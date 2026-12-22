import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { createResourceTestIndexes } from './index-specs';
import { TASK_TYPE_ID } from './helpers/types';
import { Project } from '../src/domain/project/project';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { CqrsModule, EventBus } from '@nestjs/cqrs';
import { RequestContext } from '@lib-infrastructure/core';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
} from '@lib-infrastructure/database';
import {
  CommandPublishModule,
  EventPublishModule,
  OUTBOX_COLLECTION,
} from '@lib-infrastructure/events';
import type { Connection } from 'mongoose';
import { AddProjectMemberCommand } from '../src/application/commands/member.commands';
import {
  AssignTaskCommand,
  CreateTaskCommand,
} from '../src/application/commands/task.commands';
import {
  CreateApprovalRequestCommand,
  UpdateParticipantsCommand,
} from '../src/infrastructure/commands';
import { RESOURCE_INTEGRATION_EVENTS } from '../src/infrastructure/events';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import {
  NestAddProjectMemberHandler,
  NestAssignTaskHandler,
  NestCreateTaskHandler,
} from '../src/presentation/cqrs/resource.handlers';

let testingModule: TestingModule;
let connection: Connection;
let uow: UnitOfWork;
let tasks: MongoTaskRepository;
let projects: MongoProjectRepository;
let createTaskHandler: NestCreateTaskHandler;
let assignTaskHandler: NestAssignTaskHandler;
let addMemberHandler: NestAddProjectMemberHandler;

const now = '2026-12-09T10:00:00.000Z';
const managerId = randomUUID();
const member1Id = randomUUID();
const member2Id = randomUUID();
const manager = { userId: managerId, permissions: new Set<string>() };
const projectId = randomUUID();

const originalEnv = {
  MONGODB_URI: process.env.MONGODB_URI,
  SERVICE_NAME: process.env.SERVICE_NAME,
  RABBITMQ_URI: process.env.RABBITMQ_URI,
  RABBITMQ_QUEUE: process.env.RABBITMQ_QUEUE,
};

beforeAll(async () => {
  const uri = new URL(requireTestEnv('W1_MONGO_URI'));
  uri.pathname = `/notification_events_${randomUUID().replaceAll('-', '')}`;
  Object.assign(process.env, {
    MONGODB_URI: uri.toString(),
    SERVICE_NAME: 'w-resource-management',
    RABBITMQ_URI: requireTestEnv('RESOURCE_INTEGRATION_RABBITMQ_URI'),
    RABBITMQ_QUEUE: 'notification-events-it',
  });
  testingModule = await Test.createTestingModule({
    imports: [
      CqrsModule.forRoot(),
      DatabaseModule,
      EventPublishModule.forRoot({ relay: { intervalMs: 60_000 } }),
      EventPublishModule.forFeature(RESOURCE_INTEGRATION_EVENTS),
      CommandPublishModule.forFeature([
        CreateApprovalRequestCommand,
        UpdateParticipantsCommand,
      ]),
    ],
  }).compile();
  await testingModule.init();
  connection = testingModule.get(getDatabaseConnectionToken());
  uow = testingModule.get(UnitOfWork);
  projects = new MongoProjectRepository(connection, uow);
  tasks = new MongoTaskRepository(connection, uow);
  await createResourceTestIndexes(connection);
  const eventBus = testingModule.get(EventBus);
  const clock = { now: () => now };
  createTaskHandler = new NestCreateTaskHandler(
    projects,
    tasks,
    clock,
    { next: () => randomUUID() },
    uow,
    eventBus,
  );
  assignTaskHandler = new NestAssignTaskHandler(
    projects,
    tasks,
    clock,
    uow,
    eventBus,
  );
  addMemberHandler = new NestAddProjectMemberHandler(
    projects,
    clock,
    uow,
    eventBus,
  );
});

afterAll(async () => {
  try {
    await connection?.dropDatabase();
  } finally {
    await testingModule?.close();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

beforeEach(async () => {
  await connection.collection(OUTBOX_COLLECTION).deleteMany({});
  await connection.collection('project_list_view').deleteMany({});
  await connection.collection('task_list_view').deleteMany({});
  await connection.collection('tasks').deleteMany({});
  await connection.collection('task_counters').deleteMany({});
  await connection.collection('projects').deleteMany({});
  await projects.create(
    Project.reconstitute({
      id: projectId,
      key: 'N4',
      name: 'Notification Events',
      status: 'active',
      managerId,
      managerAssignedBy: managerId,
      managerAssignedAt: now,
      members: [{ userId: member1Id, addedBy: managerId, addedAt: now }],
      createdBy: managerId,
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    }) as Project,
  );
});

it('commits task + task.assigned together on create and assign, skips non-emitting cases, and rolls back both on abort', async () => {
  const reqIdCreate = randomUUID();
  const created = await RequestContext.run(
    { requestId: reqIdCreate, actor: { type: 'user', id: managerId } },
    () =>
      createTaskHandler.execute(
        new CreateTaskCommand(
          manager,
          projectId,
          {
            typeId: TASK_TYPE_ID,
            title: 'Build notifications',
            assigneeId: member1Id,
          },
          'create-key-1',
        ),
      ),
  );
  expect(created.assigneeId).toBe(member1Id);

  const createRows = await connection
    .collection(OUTBOX_COLLECTION)
    .find({ routingKey: 'task.assigned' })
    .toArray();
  expect(createRows).toHaveLength(1);
  expect(createRows[0].envelope).toMatchObject({
    type: 'task',
    action: 'assigned',
    version: 1,
    source: 'w-resource-management',
    correlationId: reqIdCreate,
    actor: { type: 'user', id: managerId },
    activity: {
      target: {
        type: 'task',
        id: created.id,
        label: 'Build notifications',
      },
      scope: { projectId, label: 'Notification Events' },
    },
    data: {
      taskId: created.id,
      projectId,
      taskTitle: 'Build notifications',
      projectName: 'Notification Events',
      assigneeId: member1Id,
    },
  });
  expect(createRows[0].envelope.data).not.toHaveProperty('previousAssigneeId');

  // Replay and unassigned create emit nothing
  await createTaskHandler.execute(
    new CreateTaskCommand(
      manager,
      projectId,
      {
        typeId: TASK_TYPE_ID,
        title: 'Build notifications',
        assigneeId: member1Id,
      },
      'create-key-1',
    ),
  );
  const unassigned = await createTaskHandler.execute(
    new CreateTaskCommand(manager, projectId, {
      typeId: TASK_TYPE_ID,
      title: 'Unassigned task',
    }),
  );
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'task.assigned' }),
  ).toBe(1);

  // Assign null -> member1 commits task + event without previousAssigneeId
  await RequestContext.run(
    { requestId: randomUUID(), actor: { type: 'user', id: managerId } },
    () =>
      assignTaskHandler.execute(
        new AssignTaskCommand(manager, unassigned.id, member1Id),
      ),
  );
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'task.assigned' }),
  ).toBe(2);

  // Unchanged assignee emits nothing
  await assignTaskHandler.execute(
    new AssignTaskCommand(manager, unassigned.id, member1Id),
  );
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'task.assigned' }),
  ).toBe(2);

  // Add member2 first so we can reassign member1 -> member2
  await addMemberHandler.execute(
    new AddProjectMemberCommand(manager, projectId, member2Id),
  );
  await RequestContext.run(
    { requestId: randomUUID(), actor: { type: 'user', id: managerId } },
    () =>
      assignTaskHandler.execute(
        new AssignTaskCommand(manager, unassigned.id, member2Id),
      ),
  );
  const assignRows = await connection
    .collection(OUTBOX_COLLECTION)
    .find({
      routingKey: 'task.assigned',
      'envelope.data.taskId': unassigned.id,
    })
    .sort({ _id: 1 })
    .toArray();
  expect(assignRows).toHaveLength(2);
  const reassignRow = assignRows.find(
    (row) => row.envelope.data.assigneeId === member2Id,
  )!;
  expect(reassignRow.envelope.data).toEqual({
    typeId: TASK_TYPE_ID,
    status: 'todo',
    entityVersion: 3,
    taskId: unassigned.id,
    projectId,
    taskTitle: 'Unassigned task',
    projectName: 'Notification Events',
    assigneeId: member2Id,
    previousAssigneeId: member1Id,
  });

  // Unassign emits nothing
  await assignTaskHandler.execute(
    new AssignTaskCommand(manager, unassigned.id, null),
  );
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'task.assigned' }),
  ).toBe(3);

  // Rollback CreateTaskCommand leaves neither task nor outbox row
  const tasksBeforeRollback = await connection
    .collection('tasks')
    .countDocuments({});
  await expect(
    uow.run(async () => {
      const rolledBack = await createTaskHandler.execute(
        new CreateTaskCommand(manager, projectId, {
          typeId: TASK_TYPE_ID,
          title: 'Rollback created task',
          assigneeId: member1Id,
        }),
      );
      expect(await tasks.find(rolledBack.id)).not.toBeNull();
      uow.beforeCommit(async () => {
        expect(
          await connection
            .collection(OUTBOX_COLLECTION)
            .countDocuments(
              { routingKey: 'task.assigned' },
              { session: uow.currentSession() },
            ),
        ).toBe(4);
        throw new Error('rollback create task');
      });
    }),
  ).rejects.toThrow('rollback create task');
  expect(await connection.collection('tasks').countDocuments({})).toBe(
    tasksBeforeRollback,
  );
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'task.assigned' }),
  ).toBe(3);

  // Rollback AssignTaskCommand leaves neither updated task nor outbox row
  const beforeAssignVersion = (await tasks.find(unassigned.id))!.version;
  await expect(
    uow.run(async () => {
      await assignTaskHandler.execute(
        new AssignTaskCommand(manager, unassigned.id, member1Id),
      );
      expect((await tasks.find(unassigned.id))?.assigneeId).toBe(member1Id);
      uow.beforeCommit(async () => {
        expect(
          await connection
            .collection(OUTBOX_COLLECTION)
            .countDocuments(
              { routingKey: 'task.assigned' },
              { session: uow.currentSession() },
            ),
        ).toBe(4);
        throw new Error('rollback assign task');
      });
    }),
  ).rejects.toThrow('rollback assign task');
  expect(await tasks.find(unassigned.id)).toMatchObject({
    assigneeId: null,
    version: beforeAssignVersion,
  });
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'task.assigned' }),
  ).toBe(3);
});

it('commits project member addition + project.member_added together, skips duplicates/replays, and rolls back both on abort', async () => {
  const reqId = randomUUID();
  await RequestContext.run(
    { requestId: reqId, actor: { type: 'user', id: managerId } },
    () =>
      addMemberHandler.execute(
        new AddProjectMemberCommand(
          manager,
          projectId,
          member2Id,
          'member-add-key',
        ),
      ),
  );

  const projectAfterAdd = await projects.find(projectId);
  expect(projectAfterAdd?.members.map((m) => m.userId)).toEqual([
    member1Id,
    member2Id,
  ]);
  expect(projectAfterAdd?.version).toBe(2);

  const memberEvents = await connection
    .collection(OUTBOX_COLLECTION)
    .find({ routingKey: 'project.member_added' })
    .toArray();
  expect(memberEvents).toHaveLength(1);
  expect(memberEvents[0].envelope).toMatchObject({
    type: 'project',
    action: 'member_added',
    version: 1,
    source: 'w-resource-management',
    correlationId: reqId,
    actor: { type: 'user', id: managerId },
    activity: {
      target: {
        type: 'project',
        id: projectId,
        label: 'Notification Events',
      },
      scope: { projectId, label: 'Notification Events' },
    },
    data: {
      projectId,
      projectName: 'Notification Events',
      userId: member2Id,
    },
  });

  // Idempotent replay and existing member emit nothing
  await addMemberHandler.execute(
    new AddProjectMemberCommand(
      manager,
      projectId,
      member2Id,
      'member-add-key',
    ),
  );
  await expect(
    addMemberHandler.execute(
      new AddProjectMemberCommand(manager, projectId, member2Id, 'other-key'),
    ),
  ).rejects.toMatchObject({ code: 'MEMBER_EXISTS' });
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'project.member_added' }),
  ).toBe(1);

  // Rollback AddProjectMemberCommand leaves neither member nor outbox row
  const member3Id = randomUUID();
  await expect(
    uow.run(async () => {
      await addMemberHandler.execute(
        new AddProjectMemberCommand(manager, projectId, member3Id),
      );
      expect(
        (await projects.find(projectId))?.members.some(
          (m) => m.userId === member3Id,
        ),
      ).toBe(true);
      uow.beforeCommit(async () => {
        expect(
          await connection
            .collection(OUTBOX_COLLECTION)
            .countDocuments(
              { routingKey: 'project.member_added' },
              { session: uow.currentSession() },
            ),
        ).toBe(2);
        throw new Error('rollback add member');
      });
    }),
  ).rejects.toThrow('rollback add member');

  const projectAfterRollback = await projects.find(projectId);
  expect(
    projectAfterRollback?.members.some((m) => m.userId === member3Id),
  ).toBe(false);
  expect(projectAfterRollback?.version).toBe(2);
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'project.member_added' }),
  ).toBe(1);
});
