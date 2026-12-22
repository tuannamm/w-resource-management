import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { createResourceTestIndexes } from './index-specs';
import { Task } from '../src/domain/task/task';
import { Project } from '../src/domain/project/project';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'mongoose';
import { UnitOfWork } from '@lib-infrastructure/database';
import { ChangeTaskStatusHandler } from '../src/application/commands/task-command.handlers';
import { ChangeTaskStatusCommand } from '../src/application/commands/task.commands';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';

it('rolls back the task save with the real UnitOfWork when publication fails', async () => {
  const connection = await createConnection(requireTestEnv('W1_MONGO_URI'), {
    dbName: `task_transaction_${randomUUID()}`,
  }).asPromise();
  try {
    const uow = new UnitOfWork(connection);
    const projects = new MongoProjectRepository(connection, uow);
    const tasks = new MongoTaskRepository(connection, uow);
    await createResourceTestIndexes(connection);
    const now = '2026-12-05T09:00:00.000Z';
    const actor = { userId: randomUUID(), permissions: new Set<string>() };
    const projectId = randomUUID(),
      taskId = randomUUID();
    await projects.create(
      Project.reconstitute({
        id: projectId,
        key: 'TX',
        name: 'Transaction',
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
        title: 'Rollback',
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
    const publish = jest.fn(async () => {
      expect(uow.inTransaction()).toBe(true);
      expect(await tasks.find(taskId)).toMatchObject({
        status: 'in_review',
        version: 2,
      });
      throw new Error('publication failed after save');
    });
    const handler = new ChangeTaskStatusHandler(
      projects,
      tasks,
      { now: () => now },
      uow,
      { publish },
    );
    await expect(
      handler.execute(new ChangeTaskStatusCommand(actor, taskId, 'in_review')),
    ).rejects.toThrow('publication failed after save');
    expect(publish).toHaveBeenCalledTimes(1);
    expect(await tasks.find(taskId)).toMatchObject({
      status: 'in_progress',
      version: 1,
      updatedAt: now,
    });
    expect(uow.inTransaction()).toBe(false);
  } finally {
    try {
      await connection.dropDatabase();
    } finally {
      await connection.close();
    }
  }
}, 30000);
