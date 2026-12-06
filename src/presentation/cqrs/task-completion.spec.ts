import { randomUUID } from 'node:crypto';
import type { EventBus } from '@nestjs/cqrs';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { NestChangeTaskStatusHandler } from './resource.handlers';
import { TaskCompletedEvent } from '../../infrastructure/events/task-completed.event';
import { ChangeTaskStatusCommand } from '../../application/commands/task.commands';
import type {
  ProjectRepository,
  TaskRepository,
} from '../../application/ports/resource.ports';

it('publishes TaskCompletedEvent through CQRS while UnitOfWork is active', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-resource-management';
  try {
    const actor = { userId: randomUUID(), permissions: new Set<string>() };
    const taskId = randomUUID(),
      projectId = randomUUID();
    const now = '2026-12-05T09:00:00.000Z';
    let active = false;
    const run = async <T>(fn: () => Promise<T>) => {
      active = true;
      try {
        return await fn();
      } finally {
        active = false;
      }
    };
    const publish = jest.fn(async (event) => {
      expect(active).toBe(true);
      expect(event).toBeInstanceOf(TaskCompletedEvent);
      expect(event.data).toEqual({
        taskTitle: 'Task title',
        projectName: 'Project name',
        taskId,
        projectId,
        completedBy: actor.userId,
        completedAt: now,
      });
    });
    const handler = new NestChangeTaskStatusHandler(
      {
        find: async () => ({
          name: 'Project name',
          id: projectId,
          managerId: actor.userId,
          status: 'active',
          deletedAt: null,
          members: [],
        }),
      } as unknown as ProjectRepository,
      {
        find: async () => ({
          title: 'Task title',
          id: taskId,
          projectId,
          status: 'in_review',
          deletedAt: null,
          version: 1,
        }),
        save: async () => true,
      } as unknown as TaskRepository,
      { now: () => now },
      { run } as UnitOfWork,
      { publish } as unknown as EventBus,
    );
    await handler.execute(new ChangeTaskStatusCommand(actor, taskId, 'done'));
    expect(publish).toHaveBeenCalledTimes(1);
  } finally {
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
});
