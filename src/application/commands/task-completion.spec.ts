import { ChangeTaskStatusHandler } from './task-command.handlers';
import { ChangeTaskStatusCommand } from './task.commands';
import type { Task } from '../../domain/task/task';
import type { Project } from '../../domain/project/project';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { TaskCompletedData } from '../ports/task-completion.ports';

const now = '2026-12-05T09:00:00.000Z';
const actor = { userId: 'manager', permissions: new Set<string>() };

function fixture(status: Task['status']) {
  let inTransaction = false;
  const task = {
    title: 'Task title',
    id: 'task',
    projectId: 'project',
    status,
    version: 1,
    deletedAt: null,
  } as Task;
  const project = {
    name: 'Project name',
    id: 'project',
    managerId: actor.userId,
    status: 'active',
    members: [],
    deletedAt: null,
  } as unknown as Project;
  const findTask = jest.fn(async () => {
    expect(inTransaction).toBe(true);
    return structuredClone(task);
  });
  const save = jest.fn(async () => {
    expect(inTransaction).toBe(true);
    return true;
  });
  const publish = jest.fn(async (_data: TaskCompletedData) => {
    expect(inTransaction).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });
  const run = jest.fn(async (fn: () => Promise<unknown>) => {
    inTransaction = true;
    try {
      return await fn();
    } finally {
      inTransaction = false;
    }
  });
  const handler = new ChangeTaskStatusHandler(
    { find: async () => project } as unknown as ProjectRepository,
    { find: findTask, save } as unknown as TaskRepository,
    { now: () => now },
    { run: run as <T>(fn: () => Promise<T>) => Promise<T> },
    { publish },
  );
  return { handler, save, publish, run };
}

it('publishes the thin completion data after saving in_review -> done inside the transaction', async () => {
  const { handler, save, publish, run } = fixture('in_review');
  const result = await handler.execute(
    new ChangeTaskStatusCommand(actor, 'task', 'done', 1),
  );
  expect(result.status).toBe('done');
  expect(run).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ status: 'done', version: 2, updatedAt: now }),
    1,
  );
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledWith({
    taskTitle: 'Task title',
    projectName: 'Project name',
    taskId: 'task',
    projectId: 'project',
    completedBy: 'manager',
    completedAt: now,
  });
});

it.each([
  ['todo', 'in_progress'],
  ['in_progress', 'todo'],
  ['in_progress', 'in_review'],
  ['in_review', 'in_progress'],
  ['done', 'in_progress'],
  ['done', 'done'],
] as const)('does not publish for %s -> %s', async (from, to) => {
  const { handler, publish, save } = fixture(from);
  await handler.execute(new ChangeTaskStatusCommand(actor, 'task', to));
  expect(publish).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledTimes(from === to ? 0 : 1);
});

it.each(['todo', 'in_progress'] as const)(
  'keeps the invalid %s -> done transition rejected',
  async (from) => {
    const { handler, publish, save } = fixture(from);
    await expect(
      handler.execute(new ChangeTaskStatusCommand(actor, 'task', 'done')),
    ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect(save).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  },
);

it('does not publish when the versioned save fails', async () => {
  const { handler, publish, save } = fixture('in_review');
  save.mockResolvedValue(false);
  await expect(
    handler.execute(new ChangeTaskStatusCommand(actor, 'task', 'done')),
  ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
  expect(publish).not.toHaveBeenCalled();
});

it('propagates an asynchronous publish failure to the transaction', async () => {
  const { handler, publish } = fixture('in_review');
  publish.mockRejectedValue(new Error('outbox unavailable'));
  await expect(
    handler.execute(new ChangeTaskStatusCommand(actor, 'task', 'done')),
  ).rejects.toThrow('outbox unavailable');
});
