import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { createResourceTestIndexes } from './index-specs';
import { Task } from '../src/domain/task/task';
import { Project } from '../src/domain/project/project';
import 'reflect-metadata';
import {
  CreateApprovalRequestCommand,
  UpdateParticipantsCommand,
} from '../src/infrastructure/commands';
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
} from '@lib-infrastructure/events';
import type { Connection } from 'mongoose';
import { ChangeTaskStatusCommand } from '../src/application/commands/task.commands';
import { NestChangeTaskStatusHandler } from '../src/presentation/cqrs/resource.handlers';
import { RESOURCE_INTEGRATION_EVENTS } from '../src/infrastructure/events';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';

let testingModule: TestingModule;
let connection: Connection;
let uow: UnitOfWork;
let tasks: MongoTaskRepository;
let projects: MongoProjectRepository;
let handler: NestChangeTaskStatusHandler;
const now = '2026-12-05T09:00:00.000Z';
const actor = { userId: randomUUID(), permissions: new Set<string>() };
const projectId = randomUUID(),
  taskId = randomUUID();
const originalEnv = {
  MONGODB_URI: process.env.MONGODB_URI,
  SERVICE_NAME: process.env.SERVICE_NAME,
  RABBITMQ_URI: process.env.RABBITMQ_URI,
  RABBITMQ_QUEUE: process.env.RABBITMQ_QUEUE,
};

beforeAll(async () => {
  const uri = new URL(requireTestEnv('W1_MONGO_URI'));
  uri.pathname = `/event_rollback_${randomUUID().replaceAll('-', '')}`;
  Object.assign(process.env, {
    MONGODB_URI: uri.toString(),
    SERVICE_NAME: 'w-resource-management',
    RABBITMQ_URI: requireTestEnv('RESOURCE_INTEGRATION_RABBITMQ_URI'),
    RABBITMQ_QUEUE: 'event-rollback',
  });
  testingModule = await Test.createTestingModule({
    imports: [
      CqrsModule.forRoot(),
      DatabaseModule,
      EventPublishModule.forRoot({ relay: { intervalMs: 60000 } }),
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
  handler = new NestChangeTaskStatusHandler(
    projects,
    tasks,
    { now: () => now },
    uow,
    testingModule.get(EventBus),
    testingModule.get(CommandBus),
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
  await connection.collection('event_outbox').deleteMany({});
  await connection.collection('project_list_view').deleteMany({});
  await connection.collection('task_list_view').deleteMany({});
  await connection.collection('tasks').deleteMany({});
  await connection.collection('projects').deleteMany({});
  await projects.create(
    Project.reconstitute({
      id: projectId,
      key: 'EV3',
      name: 'Rollback',
      status: 'active',
      managerId: actor.userId,
      managerAssignedBy: actor.userId,
      managerAssignedAt: now,
      members: [],
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    }) as Project,
  );
  await tasks.create(
    Task.reconstitute({
      id: taskId,
      projectId,
      number: 1,
      title: 'Complete atomically',
      status: 'in_progress',
      priority: 'medium',
      assigneeId: actor.userId,
      reporterId: actor.userId,
      labels: [],
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    }) as Task,
  );
});

it('rolls back the saved task, event and command when work fails before commit', async () => {
  await expect(
    uow.run(async () => {
      await handler.execute(
        new ChangeTaskStatusCommand(actor, taskId, 'in_review'),
      );
      expect((await tasks.find(taskId))?.status).toBe('in_review');
      uow.beforeCommit(async () => {
        expect(
          await connection
            .collection('event_outbox')
            .countDocuments({}, { session: uow.currentSession() }),
        ).toBe(2);
        throw new Error('failure after save and publish');
      });
    }),
  ).rejects.toThrow('failure after save and publish');
  expect(await tasks.find(taskId)).toMatchObject({
    status: 'in_progress',
    version: 1,
    updatedAt: now,
  });
  expect(await connection.collection('event_outbox').countDocuments({})).toBe(
    0,
  );
  expect((await projects.find(projectId))?.approvalRevision).toBeUndefined();
});

it('commits one review event and one approval command and does not add another on a repeated in_review command', async () => {
  await handler.execute(
    new ChangeTaskStatusCommand(actor, taskId, 'in_review'),
  );
  await handler.execute(
    new ChangeTaskStatusCommand(actor, taskId, 'in_review'),
  );
  expect(await tasks.find(taskId)).toMatchObject({
    status: 'in_review',
    version: 2,
  });
  const rows = await connection
    .collection('event_outbox')
    .find({ source: 'w-resource-management' })
    .toArray();
  expect(rows).toHaveLength(2);
  expect((await projects.find(projectId))?.approvalRevision).toBe(1);
  const command = rows.find((row) => row.kind === 'command')!;
  expect(command.envelope).toMatchObject({
    pattern: 'approval.create_request',
    target: 'w-manage-approval',
    version: 2,
  });
  const event = rows.find((row) => row.kind === 'event')!;
  expect(event.envelope).not.toHaveProperty('approval');
  expect(event.routingKey).toBe('task.review_requested');
  expect(command.envelope.data).toEqual({
    subject: { type: 'task', id: taskId, label: 'Complete atomically' },
    scope: { type: 'project', id: projectId, label: 'Rollback' },
    participants: { projectManager: [actor.userId] },
  });
  expect(event.envelope.activity).toEqual({
    target: { type: 'task', id: taskId, label: 'Complete atomically' },
    scope: { projectId, label: 'Rollback' },
  });
  expect(event.envelope.data).toEqual({
    taskId,
    projectId,
    taskTitle: 'Complete atomically',
    projectName: 'Rollback',
    managerId: actor.userId,
    typeId: null,
  });
});
