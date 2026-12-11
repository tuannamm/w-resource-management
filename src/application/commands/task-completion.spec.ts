import { Project } from '../../domain/project/project';
import { Task } from '../../domain/task/task';
import { ChangeTaskStatusHandler } from './task-command.handlers';
import { ChangeTaskStatusCommand } from './task.commands';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { TaskReviewRequestedPayload } from '../ports/task-completion.ports';

const now = '2026-12-05T09:00:00.000Z';
const actor = { userId: 'manager', permissions: new Set<string>() };

function fixture(status: Task['status'], extra: Partial<Task> = {}) {
  let inTransaction = false;
  const task = Task.reconstitute({
    title: 'Task title',
    id: 'task',
    projectId: 'project',
    status,
    version: 1,
    deletedAt: null,
    ...extra,
  }) as Task;
  const project = Project.reconstitute({
    name: 'Project name',
    id: 'project',
    managerId: actor.userId,
    status: 'active',
    members: [],
    deletedAt: null,
  }) as unknown as Project;
  const findTask = jest.fn(async () => {
    expect(inTransaction).toBe(true);
    return Task.reconstitute(structuredClone(task));
  });
  const lockManager = jest.fn(async () => {
    expect(inTransaction).toBe(true);
    expect(save).not.toHaveBeenCalled();
    return true;
  });
  const nextApprovalRevision = jest.fn(async () => {
    expect(inTransaction).toBe(true);
    expect(lockManager).toHaveBeenCalledTimes(1);
    return 1;
  });
  const save = jest.fn(async () => {
    expect(inTransaction).toBe(true);
    return true;
  });
  const publish = jest.fn(async (_data: TaskReviewRequestedPayload) => {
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
    {
      find: async () => project,
      lockManager,
      lockActiveForTask: jest.fn(async () => true),
      nextApprovalRevision,
    } as unknown as ProjectRepository,
    { find: findTask, save } as unknown as TaskRepository,
    { now: () => now },
    { run: run as <T>(fn: () => Promise<T>) => Promise<T> },
    { publish },
  );
  return { handler, save, publish, run, lockManager, nextApprovalRevision };
}

it('publishes task.review_requested after locking project manager and saving in_progress -> in_review and clears prior review metadata', async () => {
  const { handler, save, publish, run, lockManager } = fixture('in_progress', {
    reviewedBy: 'prev-pm',
    reviewedAt: '2026-12-04T09:00:00.000Z',
    reviewNote: 'Needs work',
  });
  const result = await handler.execute(
    new ChangeTaskStatusCommand(actor, 'task', 'in_review', 1),
  );
  expect(result.status).toBe('in_review');
  expect(result).not.toHaveProperty('reviewNote');
  expect(result).not.toHaveProperty('reviewedBy');
  expect(result).not.toHaveProperty('reviewedAt');
  expect(run).toHaveBeenCalledTimes(1);
  expect(lockManager).toHaveBeenCalledTimes(1);
  expect(lockManager).toHaveBeenCalledWith('project', 'manager');
  const savedTask = save.mock.calls[0][0] as Task;
  expect(savedTask).toMatchObject({
    status: 'in_review',
    version: 2,
    updatedAt: now,
  });
  expect(savedTask).not.toHaveProperty('reviewNote');
  expect(savedTask).not.toHaveProperty('reviewedBy');
  expect(savedTask).not.toHaveProperty('reviewedAt');
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledWith(
    {
      taskId: 'task',
      projectId: 'project',
      taskTitle: 'Task title',
      typeId: null,
      projectName: 'Project name',
      managerId: 'manager',
    },
    1,
  );
});

it('throws a TransientTransactionError when project manager lock does not match so UnitOfWork retries', async () => {
  const { handler, save, publish, lockManager } = fixture('in_progress');
  lockManager.mockResolvedValueOnce(false);
  await expect(
    handler.execute(new ChangeTaskStatusCommand(actor, 'task', 'in_review', 1)),
  ).rejects.toMatchObject({
    name: 'ProjectManagerLockConflictError',
    errorLabels: ['TransientTransactionError'],
  });
  expect(save).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it.each([
  ['todo', 'in_progress'],
  ['in_progress', 'todo'],
  ['in_review', 'in_review'],
  ['done', 'done'],
] as const)(
  'does not publish or lock project for %s -> %s',
  async (from, to) => {
    const { handler, publish, save, lockManager } = fixture(from);
    await handler.execute(new ChangeTaskStatusCommand(actor, 'task', to));
    expect(lockManager).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(from === to ? 0 : 1);
  },
);

it.each(['todo', 'in_progress', 'done'] as const)(
  'rejects manual transition in_review -> %s with APPROVAL_PENDING',
  async (to) => {
    const { handler, publish, save } = fixture('in_review');
    await expect(
      handler.execute(new ChangeTaskStatusCommand(actor, 'task', to)),
    ).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    expect(save).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  },
);

it.each([
  ['todo', 'done'],
  ['in_progress', 'done'],
  ['done', 'in_progress'],
  ['done', 'in_review'],
  ['done', 'todo'],
] as const)('rejects invalid %s -> %s transition', async (from, to) => {
  const { handler, publish, save } = fixture(from);
  await expect(
    handler.execute(new ChangeTaskStatusCommand(actor, 'task', to)),
  ).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  expect(save).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it('does not publish when the versioned save fails', async () => {
  const { handler, publish, save } = fixture('in_progress');
  save.mockResolvedValue(false);
  await expect(
    handler.execute(new ChangeTaskStatusCommand(actor, 'task', 'in_review')),
  ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
  expect(publish).not.toHaveBeenCalled();
});

it('propagates an asynchronous publish failure to the transaction', async () => {
  const { handler, publish } = fixture('in_progress');
  publish.mockRejectedValue(new Error('outbox unavailable'));
  await expect(
    handler.execute(new ChangeTaskStatusCommand(actor, 'task', 'in_review')),
  ).rejects.toThrow('outbox unavailable');
});
