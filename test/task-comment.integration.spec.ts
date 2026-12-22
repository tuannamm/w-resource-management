import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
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
  EventPublishModule,
  OUTBOX_COLLECTION,
} from '@lib-infrastructure/events';
import type { Connection } from 'mongoose';
import { TaskCommentHandler } from '../src/application/comments/task-comment.handler';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import { MongoTaskCommentRepository } from '../src/infrastructure/persistence/mongoose/task-comment.repository';
import {
  TaskCommentAddedEvent,
  TaskCommentEditedEvent,
  TaskCommentDeletedEvent,
} from '../src/infrastructure/events/task-comment.events';
import { createResourceTestIndexes } from './index-specs';

let testingModule: TestingModule,
  connection: Connection,
  uow: UnitOfWork,
  handler: TaskCommentHandler;
const author = randomUUID(),
  manager = randomUUID(),
  assignee = randomUUID(),
  taskId = randomUUID(),
  projectId = randomUUID();
const actor = { userId: author, permissions: new Set<string>() };
const now = '2026-12-15T00:00:00.000Z';
const env = {
  MONGODB_URI: process.env.MONGODB_URI,
  SERVICE_NAME: process.env.SERVICE_NAME,
  RABBITMQ_URI: process.env.RABBITMQ_URI,
  RABBITMQ_QUEUE: process.env.RABBITMQ_QUEUE,
};
beforeAll(async () => {
  Object.assign(process.env, {
    MONGODB_URI: requireTestEnv('W1_MONGO_URI'),
    SERVICE_NAME: 'w-resource-management',
    RABBITMQ_URI: process.env.RESOURCE_INTEGRATION_RABBITMQ_URI,
    RABBITMQ_QUEUE: 'comments-' + randomUUID(),
  });
  testingModule = await Test.createTestingModule({
    imports: [
      CqrsModule.forRoot(),
      DatabaseModule,
      EventPublishModule.forRoot({ relay: { intervalMs: 60000 } }),
      EventPublishModule.forFeature([
        TaskCommentAddedEvent,
        TaskCommentEditedEvent,
        TaskCommentDeletedEvent,
      ]),
    ],
  }).compile();
  await testingModule.init();
  connection = testingModule.get(getDatabaseConnectionToken());
  uow = testingModule.get(UnitOfWork);
  const bus = testingModule.get(EventBus);
  const projects = new MongoProjectRepository(connection, uow),
    tasks = new MongoTaskRepository(connection, uow),
    comments = new MongoTaskCommentRepository(connection, uow);
  handler = new TaskCommentHandler(
    projects,
    tasks,
    comments,
    {
      readLabel: async () => 'Author',
      readLabelSnapshot: async () => ({ label: 'Author', profileVersion: 1 }),
    },
    uow,
    {
      added: async (d) => {
        await bus.publish(new TaskCommentAddedEvent(d));
      },
      edited: async (d) => {
        await bus.publish(new TaskCommentEditedEvent(d));
      },
      deleted: async (d) => {
        await bus.publish(new TaskCommentDeletedEvent(d));
      },
    },
    { now: () => now },
    { next: () => randomUUID() },
  );
  await createResourceTestIndexes(connection);
  await connection
    .db!.createCollection(OUTBOX_COLLECTION)
    .catch(() => undefined);
  await connection.collection('projects').insertOne({
    _id: projectId as never,
    key: 'CMI',
    name: 'Comments',
    managerId: manager,
    members: [{ userId: author }],
    status: 'active',
    version: 1,
    createdAt: new Date(now),
    updatedAt: new Date(now),
    createdBy: manager,
    deletedAt: null,
  });
  await connection.collection('tasks').insertOne({
    _id: taskId as never,
    projectId,
    number: 1,
    title: 'Comments',
    assigneeId: assignee,
    createdBy: manager,
    reporterId: manager,
    status: 'todo',
    priority: 'medium',
    labels: [],
    version: 1,
    createdAt: new Date(now),
    updatedAt: new Date(now),
    deletedAt: null,
  });
}, 30000);
afterAll(async () => {
  await testingModule?.close();
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
beforeEach(async () => {
  await connection.collection('task_comments').deleteMany({});
  await connection.collection(OUTBOX_COLLECTION).deleteMany({});
});
it('commits the comment and outbox together and rolls both back on failure', async () => {
  await expect(
    uow.run(async () => {
      await handler.add(actor, taskId, 'rollback');
      throw new Error('abort');
    }),
  ).rejects.toThrow('abort');
  expect(await connection.collection('task_comments').countDocuments({})).toBe(
    0,
  );
  expect(
    await connection
      .collection(OUTBOX_COLLECTION)
      .countDocuments({ routingKey: 'task.comment_added' }),
  ).toBe(0);
  const comment = await handler.add(actor, taskId, ' persisted ');
  expect(
    await connection
      .collection('task_comments')
      .countDocuments({ _id: comment.id as never }),
  ).toBe(1);
  const row = await connection
    .collection(OUTBOX_COLLECTION)
    .findOne({ routingKey: 'task.comment_added' });
  expect(JSON.stringify(row)).toContain(comment.id);
  expect(JSON.stringify(row)).toContain(assignee);
});
it('allows one concurrent edit and reports one stale version conflict', async () => {
  const comment = await handler.add(actor, taskId, 'initial');
  const results = await Promise.allSettled([
    handler.change(actor, taskId, comment.id, 1, 'one'),
    handler.change(actor, taskId, comment.id, 1, 'two'),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((r) => r.status === 'rejected')).toMatchObject({
    reason: { code: 'CONCURRENT_UPDATE' },
  });
});
it('pages equal timestamps by id, includes tombstones, and computes recipients from deleted prior comments', async () => {
  const first = await handler.add(actor, taskId, 'one');
  await handler.change(actor, taskId, first.id, 1);
  const second = await handler.add(
    { userId: manager, permissions: new Set() },
    taskId,
    'two',
  );
  const addedEvent = await connection.collection(OUTBOX_COLLECTION).findOne({
    routingKey: 'task.comment_added',
    'envelope.data.commentId': second.id,
  });
  expect(addedEvent!.envelope.data.recipientIds.sort()).toEqual(
    [author, assignee].sort(),
  );
  const a = await handler.list(actor, taskId, undefined, 1);
  const b = await handler.list(actor, taskId, a.pageInfo.nextCursor!, 1);
  expect(a.pageInfo.hasNext).toBe(true);
  expect(b.pageInfo.hasNext).toBe(false);
  expect([a.items[0].id, b.items[0].id]).toEqual([first.id, second.id].sort());
  expect([...a.items, ...b.items].find((c) => c.id === first.id)).toMatchObject(
    { deleted: true, body: null },
  );
});
it('rejects a manager decision when project authorization changes before the guard', async () => {
  const comment = await handler.add(actor, taskId, 'body');
  const comments = new MongoTaskCommentRepository(connection, uow);
  const guard = comments.guardContext.bind(comments);
  jest
    .spyOn(comments, 'guardContext')
    .mockImplementation(async (task, managerProject) => {
      expect(managerProject?.managerId).toBe(manager);
      await connection
        .collection('projects')
        .updateOne(
          { _id: projectId as never },
          { $set: { managerId: randomUUID() }, $inc: { version: 1 } },
        );
      return guard(task, managerProject);
    });
  const projects = new MongoProjectRepository(connection, uow),
    tasks = new MongoTaskRepository(connection, uow);
  const runOnce = new UnitOfWork(connection, { maxAttempts: 1 });
  const managerHandler = new TaskCommentHandler(
    projects,
    tasks,
    comments,
    {
      readLabel: async () => null,
      readLabelSnapshot: async () => ({ label: null, profileVersion: 0 }),
    },
    runOnce,
    { added: async () => {}, edited: async () => {}, deleted: async () => {} },
    { now: () => now },
    { next: () => randomUUID() },
  );
  await expect(
    managerHandler.change(
      { userId: manager, permissions: new Set() },
      taskId,
      comment.id,
      1,
    ),
  ).rejects.toBeDefined();
  expect(
    (await connection
      .collection('task_comments')
      .findOne({ _id: comment.id as never }))!.deleted,
  ).toBe(false);
  await connection
    .collection('projects')
    .updateOne({ _id: projectId as never }, { $set: { managerId: manager } });
});

it('adds without retrying or locking the project during a concurrent unrelated project update', async () => {
  const beforeProject = await connection
    .collection('projects')
    .findOne({ _id: projectId as never });
  const beforeTask = await connection
    .collection('tasks')
    .findOne({ _id: taskId as never });
  const originalGuard = MongoTaskCommentRepository.prototype.guardContext;
  const guard = jest
    .spyOn(MongoTaskCommentRepository.prototype, 'guardContext')
    .mockImplementationOnce(async function (
      this: MongoTaskCommentRepository,
      task,
      managerProject,
    ) {
      expect(managerProject).toBeUndefined();
      await connection.collection('projects').updateOne(
        { _id: projectId as never },
        {
          $set: { description: 'Concurrent unrelated project update' },
          $inc: { version: 1 },
        },
      );
      return originalGuard.call(this, task, managerProject);
    });
  try {
    const comment = await handler.add(actor, taskId, 'No project contention');
    expect(guard).toHaveBeenCalledTimes(1);
    const project = await connection
      .collection('projects')
      .findOne({ _id: projectId as never });
    const task = await connection
      .collection('tasks')
      .findOne({ _id: taskId as never });
    expect(project!.description).toBe('Concurrent unrelated project update');
    expect(project!.version).toBe(beforeProject!.version + 1);
    expect(project!.managerLockSeq).toBe(beforeProject!.managerLockSeq);
    expect(task!.commentLockSeq).toBe((beforeTask!.commentLockSeq ?? 0) + 1);
    expect(
      await connection
        .collection('task_comments')
        .countDocuments({ _id: comment.id as never }),
    ).toBe(1);
    expect(
      await connection
        .collection(OUTBOX_COLLECTION)
        .countDocuments({
          routingKey: 'task.comment_added',
          'envelope.data.commentId': comment.id,
        }),
    ).toBe(1);
  } finally {
    guard.mockRestore();
  }
});
