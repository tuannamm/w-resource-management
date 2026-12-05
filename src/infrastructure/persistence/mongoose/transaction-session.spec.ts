import type { Connection } from 'mongoose';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { MongoTaskRepository } from './task.repository';
import { MongoProjectRepository } from './project.repository';
import type { Task } from '../../../domain/task/task';

it('uses the current transaction session for the task/project reads and task save', async () => {
  const session = { marker: 'transaction-session' };
  const currentSession = jest.fn(() => session);
  const query = {
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(null),
  };
  const model = {
    findOne: jest.fn(() => query),
    replaceOne: jest.fn(() => ({ exec: async () => ({ modifiedCount: 1 }) })),
  };
  const connection = {
    models: {
      ResourceTask: model,
      ResourceTaskCounter: {},
      ResourceProject: model,
    },
  } as unknown as Connection;
  const uow = { currentSession } as unknown as UnitOfWork;
  const tasks = new MongoTaskRepository(connection, uow);
  const projects = new MongoProjectRepository(connection, uow);
  await tasks.find('task');
  await projects.find('project');
  expect(query.session.mock.calls).toEqual([[session], [session]]);
  const task = { id: 'task', status: 'done', version: 2 } as Task;
  await tasks.save(task, 1);
  expect(model.replaceOne).toHaveBeenCalledWith(
    { _id: 'task', version: 1, deletedAt: null },
    expect.objectContaining({ _id: 'task', status: 'done', version: 2 }),
    { session },
  );
});
