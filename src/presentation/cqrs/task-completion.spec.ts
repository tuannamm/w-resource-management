import { Task } from '../../domain/task/task';
import { Project } from '../../domain/project/project';
import type { CommandBus } from '@lib-infrastructure/events';
import {
  CreateApprovalRequestCommand,
  UpdateParticipantsCommand,
} from '../../infrastructure/commands';
import { randomUUID } from 'node:crypto';
import type { EventBus } from '@nestjs/cqrs';
import type { UnitOfWork } from '@lib-infrastructure/database';
import {
  NestAddProjectMemberHandler,
  NestAssignTaskHandler,
  NestChangeTaskStatusHandler,
  NestCreateTaskHandler,
  NestSetProjectManagerHandler,
} from './resource.handlers';
import {
  ProjectManagerChangedEvent,
  ProjectMemberAddedEvent,
  TaskAssignedEvent,
  TaskReviewRequestedEvent,
} from '../../infrastructure/events';
import { noopListViewProjector } from '../../application/ports/list-views.ports';
import { AddProjectMemberCommand } from '../../application/commands/member.commands';
import { SetProjectManagerCommand } from '../../application/commands/project.commands';
import {
  AssignTaskCommand,
  ChangeTaskStatusCommand,
  CreateTaskCommand,
} from '../../application/commands/task.commands';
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
        typeId: null,
        projectName: 'Project name',
        managerId,
      });
    });
    const send = jest.fn((command) => {
      expect(active).toBe(true);
      expect(command).toBeInstanceOf(CreateApprovalRequestCommand);
      expect(command.data).toEqual({
        subject: { type: 'task', id: taskId, label: 'Task title' },
        scope: { type: 'project', id: projectId, label: 'Project name' },
        participants: { projectManager: [managerId] },
      });
    });
    const handler = new NestChangeTaskStatusHandler(
      {
        nextApprovalRevision: async () => 1,
        find: async () =>
          Project.reconstitute({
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
        find: async () =>
          Task.reconstitute({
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
      noopListViewProjector,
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
        typeId: null,
        projectName: 'Project name',
        previousManagerId,
        managerId: nextManagerId,
        status: 'active',
        memberIds: [previousManagerId],
        budgetMinutes: null,
        submittedAt: null,
        entityVersion: 2,
      });
    });
    const send = jest.fn((command) => {
      expect(active).toBe(true);
      expect(command).toBeInstanceOf(UpdateParticipantsCommand);
      expect(command.data).toEqual({
        scope: { type: 'project', id: projectId, label: 'Project name' },
        revision: 1,
        role: 'projectManager',
        userIds: [nextManagerId],
      });
    });
    const handler = new NestSetProjectManagerHandler(
      {
        nextApprovalRevision: async () => 1,
        find: async () =>
          Project.reconstitute({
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
      noopListViewProjector,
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

it('publishes TaskAssignedEvent through CQRS on CreateTask and AssignTask while UnitOfWork is active', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-resource-management';
  try {
    const actor = { userId: randomUUID(), permissions: new Set<string>() };
    const memberId = randomUUID();
    const projectId = randomUUID();
    const taskId = randomUUID();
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
    const published: unknown[] = [];
    const publish = jest.fn(async (event) => {
      expect(active).toBe(true);
      expect(event).toBeInstanceOf(TaskAssignedEvent);
      published.push(event);
    });
    const projectRecord = Project.reconstitute({
      id: projectId,
      name: 'Project name',
      managerId: actor.userId,
      status: 'active',
      deletedAt: null,
      members: [{ userId: memberId }],
      version: 1,
    });
    const lockActiveForTask = jest.fn(async () => true);
    const createHandler = new NestCreateTaskHandler(
      {
        find: async () => projectRecord,
        lockActiveForTask,
      } as unknown as ProjectRepository,
      {
        nextNumber: async () => 1,
        create: async () => undefined,
      } as unknown as TaskRepository,
      { now: () => now },
      { next: () => taskId },
      { run } as UnitOfWork,
      { publish } as unknown as EventBus,
      noopListViewProjector,
    );
    await createHandler.execute(
      new CreateTaskCommand(actor, projectId, {
        title: 'Task title',
        assigneeId: memberId,
      }),
    );

    const assignHandler = new NestAssignTaskHandler(
      {
        find: async () => projectRecord,
        lockActiveForTask,
      } as unknown as ProjectRepository,
      {
        find: async () =>
          Task.reconstitute({
            id: taskId,
            projectId,
            title: 'Task title',
            status: 'todo',
            assigneeId: memberId,
            reporterId: actor.userId,
            deletedAt: null,
            version: 1,
          }),
        save: async () => true,
      } as unknown as TaskRepository,
      { now: () => now },
      { run } as UnitOfWork,
      { publish } as unknown as EventBus,
      noopListViewProjector,
    );
    await assignHandler.execute(
      new AssignTaskCommand(actor, taskId, actor.userId),
    );

    expect(publish).toHaveBeenCalledTimes(2);
    expect((published[0] as TaskAssignedEvent).data).toEqual({
      taskId,
      projectId,
      taskTitle: 'Task title',
      typeId: null,
      projectName: 'Project name',
      assigneeId: memberId,
      status: 'todo',
      entityVersion: 1,
    });
    expect((published[1] as TaskAssignedEvent).data).toEqual({
      taskId,
      projectId,
      taskTitle: 'Task title',
      typeId: null,
      projectName: 'Project name',
      assigneeId: actor.userId,
      previousAssigneeId: memberId,
      status: 'todo',
      entityVersion: 2,
    });
  } finally {
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
});

it('publishes ProjectMemberAddedEvent through CQRS while UnitOfWork is active', async () => {
  const previous = process.env.SERVICE_NAME;
  process.env.SERVICE_NAME = 'w-resource-management';
  try {
    const actor = { userId: randomUUID(), permissions: new Set<string>() };
    const memberId = randomUUID();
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
      expect(event).toBeInstanceOf(ProjectMemberAddedEvent);
      expect(event.data).toEqual({
        projectId,
        typeId: null,
        projectName: 'Project name',
        userId: memberId,
        managerId: actor.userId,
        status: 'active',
        memberIds: [memberId],
        budgetMinutes: null,
        submittedAt: null,
        entityVersion: 2,
      });
    });
    const handler = new NestAddProjectMemberHandler(
      {
        find: async () =>
          Project.reconstitute({
            id: projectId,
            name: 'Project name',
            managerId: actor.userId,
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
      noopListViewProjector,
    );
    await handler.execute(
      new AddProjectMemberCommand(actor, projectId, memberId),
    );
    expect(publish).toHaveBeenCalledTimes(1);
  } finally {
    if (previous === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previous;
  }
});
