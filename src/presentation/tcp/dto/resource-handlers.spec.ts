import { Task } from '../../../domain/task/task';
import { Project } from '../../../domain/project/project';
import 'reflect-metadata';
import {
  CreateProjectHandler,
  UpdateProjectHandler,
} from '../../../application/commands/project-command.handlers';
import {
  CreateProjectCommand,
  UpdateProjectCommand,
} from '../../../application/commands/project.commands';
import {
  CreateTaskHandler,
  UpdateTaskHandler,
} from '../../../application/commands/task-command.handlers';
import {
  CreateTaskCommand,
  UpdateTaskCommand,
} from '../../../application/commands/task.commands';
import type {
  ProjectRepository,
  TaskRepository,
} from '../../../application/ports/resource.ports';
import { ProjectCreateDto, ProjectPatchDto } from './project.dto';
import { TaskCreateDto, TaskPatchDto } from './task.dto';
import { parseGatewayInput as parse } from '@lib-infrastructure/gateway-rpc/worker';

const userId = 'f15f2764-9776-4f15-a4b2-5c2fc6f19b18';
const actor = { userId, permissions: new Set<string>() };
const now = '2026-11-30T00:00:00.000Z';
const clock = { now: () => now };
const ids = { next: () => 'new-id' };
function setup() {
  const project: Project = Project.reconstitute({
    id: 'project',
    key: 'PM',
    name: 'Old project',
    description: 'Keep project description',
    startDate: '2026-11-01',
    endDate: '2026-12-01',
    status: 'active',
    managerId: userId,
    managerAssignedBy: userId,
    managerAssignedAt: now,
    members: [],
    createdBy: userId,
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
  });
  const task: Task = Task.reconstitute({
    id: 'task',
    projectId: project.id,
    number: 1,
    title: 'Old task',
    description: 'Keep task description',
    dueDate: '2026-12-01',
    priority: 'high',
    labels: ['keep'],
    estimateMinutes: 60,
    status: 'todo',
    assigneeId: null,
    reporterId: userId,
    createdBy: userId,
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
  });
  const projects: ProjectRepository = {
    find: jest.fn(async () => Project.reconstitute(structuredClone(project))),
    findMany: jest.fn(async (ids) =>
      ids.includes(project.id)
        ? [Project.reconstitute(structuredClone(project))]
        : [],
    ),
    findByIdempotency: jest.fn(),
    create: jest.fn(),
    save: jest.fn(async () => true),
    nextApprovalRevision: async () => 1,
    lockManager: jest.fn(async () => true),
    lockActiveForTask: jest.fn(async () => true),
  };
  const tasks: TaskRepository = {
    find: jest.fn(async () => Task.reconstitute(structuredClone(task))),
    findMany: jest.fn(async (ids) =>
      ids.includes(task.id) ? [Task.reconstitute(structuredClone(task))] : [],
    ),
    findByIdempotency: jest.fn(),
    create: jest.fn(),
    save: jest.fn(async () => true),
    nextNumber: jest.fn(async () => 1),
    countOpen: jest.fn(),
    reassignOpen: jest.fn(),
  };
  return { projects, tasks, project, task };
}

describe('real DTOs passed to resource handlers', () => {
  it('preserves omitted task fields when only title is patched', async () => {
    const { projects, tasks, task } = setup();
    const input = parse(TaskPatchDto, { title: 'New title' });
    const result = await new UpdateTaskHandler(projects, tasks, clock, {
      run: (fn) => fn(),
    }).execute(new UpdateTaskCommand(actor, task.id, input));
    const expected = {
      description: task.description,
      dueDate: task.dueDate,
      priority: task.priority,
      labels: task.labels,
      estimateMinutes: task.estimateMinutes,
    };
    expect(result).toMatchObject({ title: 'New title', ...expected });
    expect(tasks.save).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'New title', ...expected }),
      1,
    );
    expect(Object.keys(input)).toEqual(['title']);
  });

  it('preserves omitted project fields when only name is patched', async () => {
    const { projects, project } = setup();
    const input = parse(ProjectPatchDto, { name: 'New name' });
    const result = await new UpdateProjectHandler(projects, clock, {
      run: (fn) => fn(),
    }).execute(new UpdateProjectCommand(actor, project.id, input));
    const expected = {
      description: project.description,
      startDate: project.startDate,
      endDate: project.endDate,
    };
    expect(result).toMatchObject({ name: 'New name', ...expected });
    expect(projects.save).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'New name', ...expected }),
      1,
    );
    expect(Object.keys(input)).toEqual(['name']);
  });

  it('creates documents without undefined keys when optional DTO fields are omitted', async () => {
    const { projects, tasks, project } = setup();
    await new CreateProjectHandler(projects, clock, ids, {
      run: (fn) => fn(),
    }).execute(
      new CreateProjectCommand(
        actor,
        parse(ProjectCreateDto, {
          key: 'PM',
          name: 'Project',
          managerId: userId,
          typeId: userId,
        }),
      ),
    );
    await new CreateTaskHandler(
      projects,
      tasks,
      clock,
      ids,
      { run: (fn) => fn() },
      { publish: jest.fn() },
    ).execute(
      new CreateTaskCommand(
        actor,
        project.id,
        parse(TaskCreateDto, { title: 'Task', typeId: userId }),
      ),
    );
    const createdProject = jest.mocked(projects.create).mock.calls[0][0];
    const createdTask = jest.mocked(tasks.create).mock.calls[0][0];
    expect(Object.values(createdProject)).not.toContain(undefined);
    expect(Object.values(createdTask)).not.toContain(undefined);
    for (const field of ['description', 'startDate', 'endDate'])
      expect(createdProject).not.toHaveProperty(field);
    for (const field of ['description', 'dueDate', 'estimateMinutes'])
      expect(createdTask).not.toHaveProperty(field);
    expect(createdTask).toMatchObject({
      priority: 'medium',
      labels: [],
      assigneeId: null,
    });
  });
});
