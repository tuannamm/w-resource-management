import type { Project } from '../../domain/project/project';
import type { Actor } from '../../domain/project/project-access';
import type { Task } from '../../domain/task/task';
import {
  AddProjectMemberHandler,
  RemoveProjectMemberHandler,
} from '../commands/member-command.handlers';
import {
  AddProjectMemberCommand,
  RemoveProjectMemberCommand,
} from '../commands/member.commands';
import {
  ArchiveProjectHandler,
  CreateProjectHandler,
  DeleteProjectHandler,
  RestoreProjectHandler,
  SetProjectManagerHandler,
  UpdateProjectHandler,
} from '../commands/project-command.handlers';
import {
  ArchiveProjectCommand,
  CreateProjectCommand,
  DeleteProjectCommand,
  UpdateProjectCommand,
} from '../commands/project.commands';
import {
  AssignTaskHandler,
  ChangeTaskStatusHandler,
  CreateTaskHandler,
  DeleteTaskHandler,
  UpdateTaskHandler,
} from '../commands/task-command.handlers';
import {
  ChangeTaskStatusCommand,
  CreateTaskCommand,
  DeleteTaskCommand,
  UpdateTaskCommand,
} from '../commands/task.commands';
import type {
  Clock,
  IdGenerator,
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import { ListMembersHandler } from '../queries/member-query.handlers';
import {
  GetProjectHandler,
  ListProjectsHandler,
} from '../queries/project-query.handlers';
import { GetProjectQuery } from '../queries/project.queries';
import {
  GetTaskHandler,
  ListMyTasksHandler,
  ListTasksHandler,
} from '../queries/task-query.handlers';
const actor = (userId: string, ...permissions: string[]): Actor => ({
  userId,
  permissions: new Set(permissions),
});
const clone = <T>(value: T): T => structuredClone(value);
function setup() {
  const projects = new Map<string, Project>();
  const tasks = new Map<string, Task>();
  const projectRepo: ProjectRepository = {
    find: async (id) => {
      const p = projects.get(id);
      return p && !p.deletedAt ? clone(p) : null;
    },
    findByIdempotency: async (createdBy, key) =>
      clone(
        [...projects.values()].find(
          (p) => p.createdBy === createdBy && p.idempotencyKey === key,
        ) ?? null,
      ),
    list: async ({ page, limit, participantId }) => {
      const all = [...projects.values()].filter(
        (p) =>
          !p.deletedAt &&
          (!participantId ||
            p.managerId === participantId ||
            p.members.some((m) => m.userId === participantId)),
      );
      return {
        items: clone(all.slice((page - 1) * limit, page * limit)),
        total: all.length,
        page,
        limit,
      };
    },
    create: async (p) => {
      projects.set(p.id, clone(p));
    },
    save: async (p, version) => {
      if (projects.get(p.id)?.version !== version) return false;
      projects.set(p.id, clone(p));
      return true;
    },
  };
  const taskRepo: TaskRepository = {
    find: async (id) => {
      const t = tasks.get(id);
      return t && !t.deletedAt ? clone(t) : null;
    },
    findByIdempotency: async (createdBy, key) =>
      clone(
        [...tasks.values()].find(
          (t) => t.createdBy === createdBy && t.idempotencyKey === key,
        ) ?? null,
      ),
    list: async ({ page, limit, projectId, projectIds, assigneeId }) => {
      const all = [...tasks.values()].filter(
        (t) =>
          !t.deletedAt &&
          (!projectId || t.projectId === projectId) &&
          (!projectIds || projectIds.includes(t.projectId)) &&
          (!assigneeId || t.assigneeId === assigneeId),
      );
      return {
        items: clone(all.slice((page - 1) * limit, page * limit)),
        total: all.length,
        page,
        limit,
      };
    },
    nextNumber: async () => tasks.size + 1,
    create: async (t) => {
      tasks.set(t.id, clone(t));
    },
    save: async (t, version) => {
      if (tasks.get(t.id)?.version !== version) return false;
      tasks.set(t.id, clone(t));
      return true;
    },
    countOpen: async (projectId, assigneeId) =>
      [...tasks.values()].filter(
        (t) =>
          t.projectId === projectId &&
          t.assigneeId === assigneeId &&
          t.status !== 'done' &&
          !t.deletedAt,
      ).length,
    reassignOpen: async (projectId, assigneeId, replacement) => {
      let count = 0;
      for (const t of tasks.values())
        if (
          t.projectId === projectId &&
          t.assigneeId === assigneeId &&
          t.status !== 'done' &&
          !t.deletedAt
        ) {
          t.assigneeId = replacement;
          t.version++;
          count++;
        }
      return count;
    },
  };
  let next = 0;
  const ids: IdGenerator = { next: () => `id-${++next}` };
  const clock: Clock = { now: () => '2026-11-30T00:00:00.000Z' };
  return {
    handlers: {
      ListProjects: new ListProjectsHandler(projectRepo),
      GetProject: new GetProjectHandler(projectRepo),
      CreateProject: new CreateProjectHandler(projectRepo, clock, ids),
      UpdateProject: new UpdateProjectHandler(projectRepo, clock),
      ArchiveProject: new ArchiveProjectHandler(projectRepo, clock),
      RestoreProject: new RestoreProjectHandler(projectRepo, clock),
      DeleteProject: new DeleteProjectHandler(projectRepo, clock),
      SetProjectManager: new SetProjectManagerHandler(projectRepo, clock),
      ListMembers: new ListMembersHandler(projectRepo),
      AddProjectMember: new AddProjectMemberHandler(projectRepo, clock),
      RemoveProjectMember: new RemoveProjectMemberHandler(
        projectRepo,
        taskRepo,
        clock,
      ),
      ListTasks: new ListTasksHandler(projectRepo, taskRepo),
      ListMyTasks: new ListMyTasksHandler(projectRepo, taskRepo),
      GetTask: new GetTaskHandler(projectRepo, taskRepo),
      CreateTask: new CreateTaskHandler(projectRepo, taskRepo, clock, ids),
      UpdateTask: new UpdateTaskHandler(projectRepo, taskRepo, clock),
      ChangeTaskStatus: new ChangeTaskStatusHandler(
        projectRepo,
        taskRepo,
        clock,
      ),
      AssignTask: new AssignTaskHandler(projectRepo, taskRepo, clock),
      DeleteTask: new DeleteTaskHandler(projectRepo, taskRepo, clock),
    },
    projects,
    tasks,
    projectRepo,
    taskRepo,
  };
}
describe('resource use-case handlers', () => {
  it('enforces visibility and write permissions without leaking projects', async () => {
    const { handlers } = setup();
    const pm = actor('pm');
    const project = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'PM',
        name: 'Project',
        managerId: 'pm',
      }),
    );
    await expect(
      handlers.GetProject.execute(
        new GetProjectQuery(actor('outsider'), project.id),
      ),
    ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    await expect(
      handlers.GetProject.execute(
        new GetProjectQuery(
          actor('outsider', 'projects:manage-all'),
          project.id,
        ),
      ),
    ).resolves.toMatchObject({ id: project.id, myRole: null });
    await expect(
      handlers.UpdateProject.execute(
        new UpdateProjectCommand(
          actor('reader', 'projects:read-all'),
          project.id,
          {
            name: 'No',
          },
        ),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      handlers.UpdateProject.execute(
        new UpdateProjectCommand(
          actor('outsider', 'projects:manage-all'),
          project.id,
          { name: 'Yes' },
        ),
      ),
    ).resolves.toMatchObject({ name: 'Yes' });
  });
  it('replays creates and member additions without increasing versions', async () => {
    const { handlers } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(
        pm,
        { key: 'PM', name: 'Project', managerId: 'pm' },
        'project-key',
      ),
    );
    expect(
      (
        await handlers.CreateProject.execute(
          new CreateProjectCommand(
            pm,
            { key: 'OTHER', name: 'Other', managerId: 'pm' },
            'project-key',
          ),
        )
      ).id,
    ).toBe(p.id);
    const member = await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'member', 'member-key'),
    );
    expect(
      await handlers.AddProjectMember.execute(
        new AddProjectMemberCommand(pm, p.id, 'member', 'member-key'),
      ),
    ).toEqual(member);
    expect(member).not.toHaveProperty('idempotencyKey');
    expect(
      (await handlers.GetProject.execute(new GetProjectQuery(pm, p.id)))
        .version,
    ).toBe(2);
    await expect(
      handlers.AddProjectMember.execute(
        new AddProjectMemberCommand(pm, p.id, 'member', 'other'),
      ),
    ).rejects.toMatchObject({ code: 'MEMBER_EXISTS' });
  });
  it('rejects a reused create key after soft deletion and allows a removed member key again', async () => {
    const { handlers } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(
        pm,
        { key: 'PM', name: 'Project', managerId: 'pm' },
        'project-key',
      ),
    );
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'member', 'member-key'),
    );
    await handlers.RemoveProjectMember.execute(
      new RemoveProjectMemberCommand(pm, p.id, 'member'),
    );
    await expect(
      handlers.AddProjectMember.execute(
        new AddProjectMemberCommand(pm, p.id, 'member', 'member-key'),
      ),
    ).resolves.toMatchObject({ userId: 'member' });
    const t = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, { title: 'Task' }, 'task-key'),
    );
    await handlers.DeleteTask.execute(new DeleteTaskCommand(pm, t.id));
    await expect(
      handlers.CreateTask.execute(
        new CreateTaskCommand(pm, p.id, { title: 'Retry' }, 'task-key'),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_USED' });
    await handlers.ArchiveProject.execute(new ArchiveProjectCommand(pm, p.id));
    await handlers.DeleteProject.execute(new DeleteProjectCommand(pm, p.id));
    await expect(
      handlers.CreateProject.execute(
        new CreateProjectCommand(
          pm,
          { key: 'NEW', name: 'Retry', managerId: 'pm' },
          'project-key',
        ),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_USED' });
    await expect(
      handlers.CreateTask.execute(
        new CreateTaskCommand(pm, p.id, { title: 'Retry' }, 'task-key'),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_USED' });
  });
  it('rejects a deleted project replay found after a duplicate-key race', async () => {
    const { handlers, projectRepo } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(
        pm,
        { key: 'PM', name: 'Project', managerId: 'pm' },
        'key',
      ),
    );
    await handlers.ArchiveProject.execute(new ArchiveProjectCommand(pm, p.id));
    await handlers.DeleteProject.execute(new DeleteProjectCommand(pm, p.id));
    const original = projectRepo.findByIdempotency.bind(projectRepo);
    jest
      .spyOn(projectRepo, 'findByIdempotency')
      .mockResolvedValueOnce(null)
      .mockImplementation(original);
    jest.spyOn(projectRepo, 'create').mockRejectedValue({ code: 11000 });
    await expect(
      handlers.CreateProject.execute(
        new CreateProjectCommand(
          pm,
          { key: 'NEW', name: 'Retry', managerId: 'pm' },
          'key',
        ),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_USED' });
  });
  it('rejects a deleted task replay found after a duplicate-key race', async () => {
    const { handlers, taskRepo } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'PM',
        name: 'Project',
        managerId: 'pm',
      }),
    );
    const t = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, { title: 'Task' }, 'key'),
    );
    await handlers.DeleteTask.execute(new DeleteTaskCommand(pm, t.id));
    const original = taskRepo.findByIdempotency.bind(taskRepo);
    jest
      .spyOn(taskRepo, 'findByIdempotency')
      .mockResolvedValueOnce(null)
      .mockImplementation(original);
    jest.spyOn(taskRepo, 'create').mockRejectedValue({ code: 11000 });
    await expect(
      handlers.CreateTask.execute(
        new CreateTaskCommand(pm, p.id, { title: 'Retry' }, 'key'),
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_USED' });
  });
  it('checks versions and merged date ranges before writes', async () => {
    const { handlers } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'PM',
        name: 'Project',
        managerId: 'pm',
        startDate: '2026-05-01',
        endDate: '2026-06-01',
      }),
    );
    await expect(
      handlers.UpdateProject.execute(
        new UpdateProjectCommand(pm, p.id, { version: 3, name: 'X' }),
      ),
    ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
    await expect(
      handlers.UpdateProject.execute(
        new UpdateProjectCommand(pm, p.id, { startDate: '2026-07-01' }),
      ),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      handlers.UpdateProject.execute(
        new UpdateProjectCommand(pm, p.id, { version: 1, name: 'X' }),
      ),
    ).resolves.toMatchObject({ version: 2 });
  });
  it('reassigns open tasks before removing the member and preserves completed tasks', async () => {
    const { handlers, tasks } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'PM',
        name: 'Project',
        managerId: 'pm',
      }),
    );
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'member'),
    );
    const open = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, {
        title: 'Open',
        assigneeId: 'member',
      }),
    );
    const done = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, {
        title: 'Done',
        assigneeId: 'member',
      }),
    );
    tasks.get(done.id)!.status = 'done';
    await expect(
      handlers.RemoveProjectMember.execute(
        new RemoveProjectMemberCommand(pm, p.id, 'member'),
      ),
    ).rejects.toMatchObject({
      code: 'MEMBER_HAS_TASKS',
      details: { openTaskCount: 1 },
    });
    await expect(
      handlers.RemoveProjectMember.execute(
        new RemoveProjectMemberCommand(pm, p.id, 'member', 'pm'),
      ),
    ).resolves.toEqual({ reassignedTaskCount: 1 });
    expect(tasks.get(open.id)?.assigneeId).toBe('pm');
    expect(tasks.get(done.id)?.assigneeId).toBe('member');
  });
  it('sweeps open tasks assigned between the first pass and member removal', async () => {
    const { handlers, tasks, projectRepo } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'PM',
        name: 'Project',
        managerId: 'pm',
      }),
    );
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'member'),
    );
    const first = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, { title: 'First', assigneeId: 'member' }),
    );
    const late = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, { title: 'Late', assigneeId: 'pm' }),
    );
    const save = projectRepo.save.bind(projectRepo);
    jest
      .spyOn(projectRepo, 'save')
      .mockImplementation(async (project, version) => {
        const result = await save(project, version);
        tasks.get(late.id)!.assigneeId = 'member';
        return result;
      });
    await expect(
      handlers.RemoveProjectMember.execute(
        new RemoveProjectMemberCommand(pm, p.id, 'member', 'pm'),
      ),
    ).resolves.toEqual({ reassignedTaskCount: 2 });
    expect(tasks.get(first.id)?.assigneeId).toBe('pm');
    expect(tasks.get(late.id)?.assigneeId).toBe('pm');
  });
  it.each([
    ['valid reassignee', 'pm', 200],
    ['no reassignee', undefined, 409],
    ['no open tasks', undefined, 404],
  ] as const)(
    'handles removal cleanup retry: %s',
    async (_label, reassignTo, status) => {
      const { handlers, tasks, projectRepo } = setup();
      const pm = actor('pm');
      const p = await handlers.CreateProject.execute(
        new CreateProjectCommand(pm, {
          key: 'PM',
          name: 'Project',
          managerId: 'pm',
        }),
      );
      await handlers.AddProjectMember.execute(
        new AddProjectMemberCommand(pm, p.id, 'member'),
      );
      const task = await handlers.CreateTask.execute(
        new CreateTaskCommand(pm, p.id, {
          title: 'Task',
          assigneeId: 'member',
        }),
      );
      await handlers.RemoveProjectMember.execute(
        new RemoveProjectMemberCommand(pm, p.id, 'member', 'pm'),
      );
      if (status !== 404) tasks.get(task.id)!.assigneeId = 'member';
      const save = jest.spyOn(projectRepo, 'save');
      const retry = handlers.RemoveProjectMember.execute(
        new RemoveProjectMemberCommand(pm, p.id, 'member', reassignTo),
      );
      if (status === 200) {
        await expect(retry).resolves.toEqual({ reassignedTaskCount: 1 });
        expect(tasks.get(task.id)?.assigneeId).toBe('pm');
      } else {
        await expect(retry).rejects.toMatchObject({
          code: status === 409 ? 'MEMBER_HAS_TASKS' : 'MEMBER_NOT_FOUND',
        });
      }
      expect(save).not.toHaveBeenCalled();
    },
  );
  it('rejects an invalid reassignee during cleanup retry', async () => {
    const { handlers, tasks } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'PM',
        name: 'Project',
        managerId: 'pm',
      }),
    );
    const task = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, { title: 'Orphan' }),
    );
    tasks.get(task.id)!.assigneeId = 'removed';
    await expect(
      handlers.RemoveProjectMember.execute(
        new RemoveProjectMemberCommand(pm, p.id, 'removed', 'outsider'),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REASSIGNEE' });
  });
  it('enforces the task state machine and archived read-only behavior', async () => {
    const { handlers } = setup();
    const pm = actor('pm');
    const member = actor('member');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'PM',
        name: 'Project',
        managerId: 'pm',
      }),
    );
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'member'),
    );
    const t = await handlers.CreateTask.execute(
      new CreateTaskCommand(member, p.id, {
        title: 'Task',
        assigneeId: 'member',
      }),
    );
    await expect(
      handlers.ChangeTaskStatus.execute(
        new ChangeTaskStatusCommand(member, t.id, 'done'),
      ),
    ).rejects.toMatchObject({
      code: 'INVALID_TRANSITION',
      details: { from: 'todo', to: 'done' },
    });
    await handlers.ChangeTaskStatus.execute(
      new ChangeTaskStatusCommand(member, t.id, 'in_progress'),
    );
    await handlers.ChangeTaskStatus.execute(
      new ChangeTaskStatusCommand(member, t.id, 'in_review'),
    );
    await handlers.ChangeTaskStatus.execute(
      new ChangeTaskStatusCommand(member, t.id, 'done'),
    );
    await expect(
      handlers.ChangeTaskStatus.execute(
        new ChangeTaskStatusCommand(member, t.id, 'in_progress'),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await handlers.ArchiveProject.execute(new ArchiveProjectCommand(pm, p.id));
    await expect(
      handlers.UpdateTask.execute(
        new UpdateTaskCommand(pm, t.id, { title: 'No' }),
      ),
    ).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED' });
  });
});
