import type { CommandBus } from '@lib-infrastructure/events';
import {
  CreateApprovalRequestCommand,
  ReassignApproversCommand,
} from '../../infrastructure/commands';
import { randomUUID } from 'node:crypto';
import type { EventBus } from '@nestjs/cqrs';
import type { UnitOfWork } from '@lib-infrastructure/database';
import {
  NestChangeTaskStatusHandler,
  NestSetProjectManagerHandler,
} from './resource.handlers';
import {
  ProjectManagerChangedEvent,
  TaskReviewRequestedEvent,
} from '../../infrastructure/events';
import { SetProjectManagerCommand } from '../../application/commands/project.commands';
import { ChangeTaskStatusCommand } from '../../application/commands/task.commands';
import type {
  ProjectRepository,
  TaskRepository,
} from '../../application/ports/resource.ports';

it('publishes TaskReviewRequestedEvent through CQRS while UnitOfWork is active', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-resource-management';
  try {
    const actor = { userId: randomUUID(), permissions: new Set<string>() };
    const managerId = randomUUID();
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
      expect(event).toBeInstanceOf(TaskReviewRequestedEvent);
      expect(event.data).toEqual({
        taskId,
        projectId,
        taskTitle: 'Task title',
        projectName: 'Project name',
        managerId,
      });
    });
    const send = jest.fn((command) => {
      expect(active).toBe(true);
      expect(command).toBeInstanceOf(CreateApprovalRequestCommand);
      expect(command.data).toEqual({
        subject: { type: 'task', id: taskId, label: 'Task title' },
        scope: { projectId, label: 'Project name' },
        scopeRevision: 1,
        approvers: [managerId],
      });
    });
    const handler = new NestChangeTaskStatusHandler(
      {
        nextApprovalRevision: async () => 1,
        find: async () => ({
          name: 'Project name',
          id: projectId,
          managerId,
          status: 'active',
          deletedAt: null,
          members: [{ userId: actor.userId }],
        }),
        lockManager: async () => true,
      } as unknown as ProjectRepository,
      {
        find: async () => ({
          title: 'Task title',
          id: taskId,
          projectId,
          assigneeId: actor.userId,
          status: 'in_progress',
          deletedAt: null,
          version: 1,
        }),
        save: async () => true,
      } as unknown as TaskRepository,
      { now: () => now },
      { run } as UnitOfWork,
      { publish } as unknown as EventBus,
      { send } as unknown as CommandBus,
    );
    await handler.execute(
      new ChangeTaskStatusCommand(actor, taskId, 'in_review'),
    );
    expect(publish).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
});

it('publishes ProjectManagerChangedEvent through CQRS while UnitOfWork is active', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-resource-management';
  try {
    const actor = {
      userId: randomUUID(),
      permissions: new Set<string>(['projects:manage-all']),
    };
    const previousManagerId = randomUUID();
    const nextManagerId = randomUUID();
    const projectId = randomUUID();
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
      expect(event).toBeInstanceOf(ProjectManagerChangedEvent);
      expect(event.data).toEqual({
        projectId,
        projectName: 'Project name',
        previousManagerId,
        managerId: nextManagerId,
      });
    });
    const send = jest.fn((command) => {
      expect(active).toBe(true);
      expect(command).toBeInstanceOf(ReassignApproversCommand);
      expect(command.data).toEqual({
        scope: { projectId, label: 'Project name' },
        scopeRevision: 1,
        approvers: [nextManagerId],
      });
    });
    const handler = new NestSetProjectManagerHandler(
      {
        nextApprovalRevision: async () => 1,
        find: async () => ({
          name: 'Project name',
          id: projectId,
          managerId: previousManagerId,
          status: 'active',
          deletedAt: null,
          members: [],
          version: 1,
        }),
        save: async () => true,
      } as unknown as ProjectRepository,
      { now: () => now },
      { run } as UnitOfWork,
      { publish } as unknown as EventBus,
      { send } as unknown as CommandBus,
    );
    await handler.execute(
      new SetProjectManagerCommand(actor, projectId, nextManagerId),
    );
    expect(publish).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
});
