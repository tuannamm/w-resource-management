import { Project } from '../../../domain/project/project';
import { Task } from '../../../domain/task/task';
import type { Connection } from 'mongoose';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { MongoTaskRepository } from './task.repository';
import { MongoProjectRepository } from './project.repository';
import { fromDocument } from './persistence-mapper';

it('uses the current transaction session for the task/project reads, manager lock, and task save', async () => {
  const session = { marker: 'transaction-session' };
  const currentSession = jest.fn(() => session);
  const query = {
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(null),
  };
  const updateOne = jest.fn(async () => ({ matchedCount: 1 }));
  const countExec = jest.fn(async () => 2);
  const countQuery = {
    session: jest.fn().mockReturnThis(),
    exec: countExec,
  };
  const updateMany = jest.fn(() => ({
    exec: async () => ({ modifiedCount: 1 }),
  }));
  const findQuery = {
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([]),
  };
  const model = {
    find: jest.fn(() => findQuery),
    findOne: jest.fn(() => query),
    create: jest.fn(async () => undefined),
    countDocuments: jest.fn(() => countQuery),
    updateMany,
    findOneAndUpdate: jest.fn(() => ({
      lean: () => ({ exec: async () => ({ approvalRevision: 7 }) }),
    })),
    replaceOne: jest.fn(() => ({ exec: async () => ({ modifiedCount: 1 }) })),
    collection: { updateOne },
  };
  const connection = {
    models: {
      tasks: model,
      task_counters: {},
      projects: model,
    },
  } as unknown as Connection;
  const uow = { currentSession } as unknown as UnitOfWork;
  const tasks = new MongoTaskRepository(connection, uow);
  const projects = new MongoProjectRepository(connection, uow);
  await tasks.find('task');
  await tasks.findMany(['task']);
  await tasks.findByIdempotency('actor-1', 'key-1');
  await projects.find('project');
  await projects.findMany(['project']);
  await projects.findByIdempotency('actor-1', 'key-2');
  expect(query.session.mock.calls).toEqual([
    [session],
    [session],
    [session],
    [session],
  ]);
  expect(findQuery.session.mock.calls).toEqual([[session], [session]]);
  await projects.create(
    Project.reconstitute({ id: 'project-new', key: 'PRJ', version: 1 } as any),
  );
  expect(model.create).toHaveBeenCalledWith(
    [expect.objectContaining({ _id: 'project-new', key: 'PRJ', version: 1 })],
    { session },
  );
  expect(await tasks.countOpen('project', 'member')).toBe(2);
  expect(countQuery.session).toHaveBeenCalledWith(session);
  expect(
    await tasks.reassignOpen(
      'project',
      'member',
      'pm-1',
      '2026-12-09T00:00:00.000Z',
    ),
  ).toBe(1);
  expect(updateMany).toHaveBeenCalledWith(
    {
      projectId: 'project',
      assigneeId: 'member',
      status: { $ne: 'done' },
      deletedAt: null,
    },
    {
      $set: { assigneeId: 'pm-1', updatedAt: '2026-12-09T00:00:00.000Z' },
      $inc: { version: 1 },
    },
    { session },
  );
  await tasks.create(
    Task.reconstitute({ id: 'task-new', status: 'todo', version: 1 }) as Task,
  );
  expect(model.create).toHaveBeenCalledWith(
    [expect.objectContaining({ _id: 'task-new', status: 'todo', version: 1 })],
    { session },
  );
  expect(await projects.lockManager('project', 'pm-1')).toBe(true);
  expect(updateOne).toHaveBeenCalledWith(
    { _id: 'project', deletedAt: null, status: 'active', managerId: 'pm-1' },
    { $inc: { managerLockSeq: 1 } },
    { session },
  );
  expect(
    await projects.lockActiveForTask('project', {
      expectedVersion: 1,
      assigneeId: 'member-1',
    }),
  ).toBe(true);
  expect(updateOne).toHaveBeenLastCalledWith(
    {
      _id: 'project',
      deletedAt: null,
      status: 'active',
      version: 1,
      $or: [{ managerId: 'member-1' }, { 'members.userId': 'member-1' }],
    },
    { $inc: { taskLockSeq: 1 } },
    { session },
  );
  expect(await projects.nextApprovalRevision('project')).toBe(7);
  expect(model.findOneAndUpdate).toHaveBeenCalledWith(
    { _id: 'project', deletedAt: null, status: 'active' },
    { $inc: { approvalRevision: 1 } },
    { returnDocument: 'after', session },
  );
  expect(
    fromDocument({
      _id: 'project',
      name: 'P',
      managerLockSeq: 3,
      taskLockSeq: 2,
    }),
  ).toEqual({ id: 'project', name: 'P' });
  const task = Task.reconstitute({
    id: 'task',
    status: 'done',
    version: 2,
  }) as Task;
  await tasks.save(task, 1);
  expect(model.replaceOne).toHaveBeenCalledWith(
    { _id: 'task', version: 1, deletedAt: null },
    expect.objectContaining({ _id: 'task', status: 'done', version: 2 }),
    { session },
  );
});
