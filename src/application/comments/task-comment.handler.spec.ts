import { TaskCommentHandler, commentRecipients } from './task-comment.handler';
import { TaskComment } from '../../domain/task-comment/task-comment';
import type { Project } from '../../domain/project/project';
import type { Task } from '../../domain/task/task';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
const actor = { userId: 'author', permissions: new Set<string>() };
const project = {
  id: 'project',
  name: 'Project',
  managerId: 'manager',
  members: [{ userId: 'author' }],
} as Project;
const task = {
  id: 'task',
  projectId: 'project',
  title: 'Task',
  createdBy: 'creator',
  assigneeId: 'assignee',
} as Task;
function fixture() {
  const comments = {
    find: jest.fn(async () =>
      TaskComment.create(
        'id',
        'task',
        'author',
        'body',
        '2026-12-15T00:00:00.000Z',
      ),
    ),
    list: jest.fn(async () => []),
    authors: jest.fn(async () => ['old', 'old', 'author']),
    create: jest.fn(async () => {}),
    save: jest.fn(async () => true),
    guardContext: jest.fn(async () => true),
  };
  const projects = {
    find: jest.fn(async () => project),
  } as unknown as ProjectRepository;
  const tasks = {
    find: jest.fn(async () => task),
  } as unknown as TaskRepository;
  const events = {
    added: jest.fn(async () => {}),
    edited: jest.fn(async () => {}),
    deleted: jest.fn(async () => {}),
  };
  const run = jest.fn(async (work) => work());
  const handler = new TaskCommentHandler(
    projects,
    tasks,
    comments,
    {
      readLabel: async () => 'Author',
      readLabelSnapshot: async () => ({ label: 'Author', profileVersion: 1 }),
    },
    { run },
    events,
    { now: () => '2026-12-15T00:00:00.000Z' },
    { next: () => 'id' },
  );
  return { handler, comments, events, projects, tasks, run };
}
it('deduplicates recipients, excludes the author, and handles no assignee', () => {
  expect(commentRecipients('a', 'b', 'b', ['a', 'b', 'c', 'c'])).toEqual([
    'b',
    'c',
  ]);
  expect(commentRecipients('a', null, 'a', ['a'])).toEqual([]);
});
it('adds in a transaction with persisted prior authors and the current user name', async () => {
  const { handler, comments, events, run } = fixture();
  const result = await handler.add(actor, 'task', ' body ');
  expect(run).toHaveBeenCalledTimes(1);
  expect(comments.authors).toHaveBeenCalledWith('task');
  expect(comments.guardContext).toHaveBeenCalledWith(task);
  expect(events.added).toHaveBeenCalledWith(
    expect.objectContaining({
      recipientIds: ['assignee', 'creator', 'old'],
      excerpt: 'body',
    }),
  );
  expect(result).toMatchObject({
    authorName: 'Author',
    body: 'body',
    canEdit: true,
    canDelete: true,
  });
});
it.each(['add', 'list', 'change'] as const)(
  'denies %s when the task is deleted',
  async (operation) => {
    const { handler, tasks, comments } = fixture();
    jest.mocked(tasks.find).mockResolvedValue(null);
    const work =
      operation === 'add'
        ? handler.add(actor, 'task', 'body')
        : operation === 'list'
          ? handler.list(actor, 'task')
          : handler.change(actor, 'task', 'id', 1, 'edit');
    await expect(work).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
    expect(comments.create).not.toHaveBeenCalled();
  },
);
it('blocks cross-task comments and optimistic update failures', async () => {
  const { handler, comments, events } = fixture();
  comments.find.mockResolvedValueOnce(null as never);
  await expect(
    handler.change(actor, 'task', 'missing', 1, 'edit'),
  ).rejects.toMatchObject({ code: 'COMMENT_NOT_FOUND' });
  comments.save.mockResolvedValueOnce(false);
  await expect(
    handler.change(actor, 'task', 'id', 1, 'edit'),
  ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
  expect(events.edited).not.toHaveBeenCalled();
});
it('rejects an invalid cursor and numeric limits at the application boundary', async () => {
  const { handler } = fixture();
  await expect(handler.list(actor, 'task', 'bad')).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
  await expect(
    handler.list(actor, 'task', undefined, 101),
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
});
it('publishes edit/delete activity facts without addition notifications', async () => {
  const { handler, events } = fixture();
  await handler.change(actor, 'task', 'id', 1, 'edit');
  await handler.change(actor, 'task', 'id', 1);
  expect(events.edited).toHaveBeenCalledTimes(1);
  expect(events.deleted).toHaveBeenCalledWith(
    expect.objectContaining({ deletedBy: 'author' }),
  );
  expect(events.added).not.toHaveBeenCalled();
});

it.each([
  ['author', false, false],
  ['manager', false, true],
  ['manager', true, false],
  ['admin', true, false],
] as const)(
  'guards the project for a %s delete with admin=%s only when manager authority is required',
  async (userId, admin, managerRequired) => {
    const { handler, comments } = fixture();
    await handler.change(
      { userId, permissions: new Set(admin ? ['projects:manage-all'] : []) },
      'task',
      'id',
      1,
    );
    expect(comments.guardContext).toHaveBeenCalledWith(
      task,
      managerRequired ? project : undefined,
    );
  },
);
it('does not guard the project when the manager deletes their own comment or edits it', async () => {
  const { handler, comments } = fixture();
  const manager = { userId: 'manager', permissions: new Set<string>() };
  comments.find.mockImplementation(async () =>
    TaskComment.create(
      'id',
      'task',
      'manager',
      'body',
      '2026-12-15T00:00:00.000Z',
    ),
  );
  await handler.change(manager, 'task', 'id', 1);
  await handler.change(manager, 'task', 'id', 1, 'edited');
  expect(comments.guardContext).toHaveBeenCalledTimes(2);
  expect(comments.guardContext).toHaveBeenNthCalledWith(1, task, undefined);
  expect(comments.guardContext).toHaveBeenNthCalledWith(2, task, undefined);
});
it('does not persist or publish a manager delete when the guard fails', async () => {
  const { handler, comments, events } = fixture();
  comments.guardContext.mockResolvedValueOnce(false);
  await expect(
    handler.change(
      { userId: 'manager', permissions: new Set() },
      'task',
      'id',
      1,
    ),
  ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
  expect(comments.save).not.toHaveBeenCalled();
  expect(events.deleted).not.toHaveBeenCalled();
});
