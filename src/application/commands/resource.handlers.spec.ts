import { Task } from '../../domain/task/task';
import { Project } from '../../domain/project/project';
import type { Actor } from '../../domain/project/project-access';
import { ApplicationError } from '../errors/application-error';
import {
  SENIOR_MANAGER_PERMISSION,
  type AuthorizationCheckerPort,
} from '../ports/authorization.ports';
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
  SetProjectManagerCommand,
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
  AssignTaskCommand,
  ChangeTaskStatusCommand,
  CreateTaskCommand,
  DeleteTaskCommand,
  UpdateTaskCommand,
} from '../commands/task.commands';
import type {
  ListViewProjector,
  ProjectListViewReader,
  TaskListViewReader,
} from '../ports/list-views.ports';
import type {
  Clock,
  IdGenerator,
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import {
  buildProjectListViewRecord,
  buildTaskListViewRecord,
  projectParticipantIds,
} from '../read-models/list-view.mappers';
import type {
  ProjectListViewRecord,
  TaskListViewRecord,
} from '../read-models/list-views.types';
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
const clone = <T>(value: T): T =>
  value instanceof Project
    ? (Project.reconstitute(value.toSnapshot()) as T)
    : value instanceof Task
      ? (Task.reconstitute(value.toSnapshot()) as T)
      : structuredClone(value);
function setup() {
  const projects = new Map<string, Project>();
  const tasks = new Map<string, Task>();
  const projectViewsMap = new Map<string, ProjectListViewRecord>();
  const taskViewsMap = new Map<string, TaskListViewRecord>();
  const listViewProjector: ListViewProjector = {
    onProjectCreated: async (project) => {
      projectViewsMap.set(
        project.id,
        buildProjectListViewRecord(project, null),
      );
    },
    onProjectUpdated: async (project, previousName) => {
      const existing = projectViewsMap.get(project.id);
      if (!existing || project.version <= existing.sourceVersion) return;
      existing.name = project.name;
      existing.sourceVersion = project.version;
      existing.lastActivityAt = project.updatedAt;
      if (project.name !== previousName) {
        for (const tv of taskViewsMap.values()) {
          if (tv.projectId === project.id) tv.projectName = project.name;
        }
      }
    },
    onProjectStatusChanged: async (project) => {
      const existing = projectViewsMap.get(project.id);
      if (!existing || project.version <= existing.sourceVersion) return;
      existing.status = project.status;
      existing.sourceVersion = project.version;
      existing.lastActivityAt = project.updatedAt;
    },
    onProjectDeleted: async (projectId) => {
      projectViewsMap.delete(projectId);
      for (const [id, tv] of taskViewsMap) {
        if (tv.projectId === projectId) taskViewsMap.delete(id);
      }
    },
    onProjectManagerChanged: async (project) => {
      const existing = projectViewsMap.get(project.id);
      if (!existing || project.version <= existing.sourceVersion) return;
      const participants = projectParticipantIds(project);
      existing.managerId = project.managerId;
      existing.participantIds = participants;
      existing.memberCount = project.members.length + 1;
      existing.sourceVersion = project.version;
      existing.lastActivityAt = project.updatedAt;
      for (const tv of taskViewsMap.values()) {
        if (tv.projectId === project.id) tv.participantIds = [...participants];
      }
    },
    onProjectParticipantsChanged: async (project) => {
      const existing = projectViewsMap.get(project.id);
      if (!existing || project.version <= existing.sourceVersion) return;
      const participants = projectParticipantIds(project);
      existing.participantIds = participants;
      existing.memberCount = project.members.length + 1;
      existing.sourceVersion = project.version;
      existing.lastActivityAt = project.updatedAt;
      for (const tv of taskViewsMap.values()) {
        if (tv.projectId === project.id) tv.participantIds = [...participants];
      }
    },
    onTaskCreated: async (task, project) => {
      taskViewsMap.set(
        task.id,
        buildTaskListViewRecord(task, project, null, null),
      );
      const pv = projectViewsMap.get(project.id);
      if (pv) {
        pv.taskCounts[task.status] += 1;
        pv.lastActivityAt = task.updatedAt;
      }
    },
    onTaskUpdated: async (task) => {
      const tv = taskViewsMap.get(task.id);
      if (!tv || task.version <= tv.sourceVersion) return;
      tv.title = task.title;
      tv.priority = task.priority;
      tv.dueDate = task.dueDate ?? null;
      tv.updatedAt = task.updatedAt;
      tv.sourceVersion = task.version;
    },
    onTaskStatusChanged: async (task, previousStatus) => {
      const tv = taskViewsMap.get(task.id);
      if (!tv || task.version <= tv.sourceVersion) return;
      tv.status = task.status;
      tv.updatedAt = task.updatedAt;
      tv.sourceVersion = task.version;
      const pv = projectViewsMap.get(task.projectId);
      if (pv) {
        pv.taskCounts[previousStatus] = Math.max(
          0,
          pv.taskCounts[previousStatus] - 1,
        );
        pv.taskCounts[task.status] += 1;
      }
    },
    onTaskAssigned: async (task) => {
      const tv = taskViewsMap.get(task.id);
      if (!tv || task.version <= tv.sourceVersion) return;
      tv.assigneeId = task.assigneeId;
      tv.updatedAt = task.updatedAt;
      tv.sourceVersion = task.version;
    },
    onOpenTasksReassigned: async ({
      projectId,
      previousAssigneeId,
      newAssigneeId,
      updatedAt,
    }) => {
      for (const tv of taskViewsMap.values()) {
        if (
          tv.projectId === projectId &&
          tv.assigneeId === previousAssigneeId &&
          tv.status !== 'done'
        ) {
          tv.assigneeId = newAssigneeId;
          tv.updatedAt = updatedAt;
          tv.sourceVersion += 1;
        }
      }
    },
    onTaskDeleted: async (task) => {
      if (taskViewsMap.delete(task.id)) {
        const pv = projectViewsMap.get(task.projectId);
        if (pv) {
          pv.taskCounts[task.status] = Math.max(
            0,
            pv.taskCounts[task.status] - 1,
          );
        }
      }
    },
    onTaskApprovalDecisionApplied: async () => undefined,
    onApprovalRequestCreated: async () => undefined,
    onUserProfileUpdated: async () => undefined,
  };
  const projectViews: ProjectListViewReader = {
    findById: async (id) => clone(projectViewsMap.get(id) ?? null),
    list: async ({ limit = 10, cursor, participantId, status }) => {
      const all = [...projectViewsMap.values()].filter(
        (p) =>
          (!participantId || p.participantIds.includes(participantId)) &&
          (!status || p.status === status),
      );
      const start = cursor ? Number(cursor.replace(/^offset:/, '')) : 0;
      const items = clone(all.slice(start, start + limit));
      const hasNext = start + items.length < all.length;
      const hasPrev = start > 0 && items.length > 0;
      return {
        items,
        pageInfo: {
          limit,
          hasNext,
          hasPrev,
          nextCursor: hasNext ? `offset:${start + items.length}` : null,
          prevCursor: hasPrev ? `offset:${Math.max(0, start - limit)}` : null,
        },
      };
    },
  };
  const taskViews: TaskListViewReader = {
    list: async ({ limit = 10, cursor, scope, status, assigneeId }) => {
      const all = [...taskViewsMap.values()].filter((t) => {
        if ('projectId' in scope) {
          if (t.projectId !== scope.projectId) return false;
          if (
            scope.participantId &&
            !t.participantIds.includes(scope.participantId)
          ) {
            return false;
          }
          if (assigneeId && t.assigneeId !== assigneeId) return false;
        } else {
          if (t.assigneeId !== scope.assigneeId) return false;
          if (!t.participantIds.includes(scope.participantId)) return false;
        }
        if (status && t.status !== status) return false;
        return true;
      });
      const start = cursor ? Number(cursor.replace(/^offset:/, '')) : 0;
      const items = clone(all.slice(start, start + limit));
      const hasNext = start + items.length < all.length;
      const hasPrev = start > 0 && items.length > 0;
      return {
        items,
        pageInfo: {
          limit,
          hasNext,
          hasPrev,
          nextCursor: hasNext ? `offset:${start + items.length}` : null,
          prevCursor: hasPrev ? `offset:${Math.max(0, start - limit)}` : null,
        },
      };
    },
  };
  const projectRepo: ProjectRepository = {
    find: async (id) => {
      const p = projects.get(id);
      return p && !p.deletedAt ? clone(p) : null;
    },
    findMany: async (ids) =>
      ids
        .map((id) => projects.get(id))
        .filter((p): p is Project => Boolean(p && !p.deletedAt))
        .map((p) => clone(p)!),
    findByIdempotency: async (createdBy, key) =>
      clone(
        [...projects.values()].find(
          (p) => p.createdBy === createdBy && p.idempotencyKey === key,
        ) ?? null,
      ),
    create: async (p) => {
      projects.set(p.id, clone(p));
    },
    save: async (p, version) => {
      if (projects.get(p.id)?.version !== version) return false;
      projects.set(p.id, clone(p));
      return true;
    },
    nextApprovalRevision: async (id) => {
      const project = projects.get(id)!;
      project.approvalRevision = (project.approvalRevision ?? 0) + 1;
      return project.approvalRevision;
    },
    lockManager: async (projectId, expectedManagerId) => {
      const p = projects.get(projectId);
      return Boolean(
        p &&
        !p.deletedAt &&
        p.status === 'active' &&
        p.managerId === expectedManagerId,
      );
    },
    lockActiveForTask: async (projectId, expectation) => {
      const p = projects.get(projectId);
      return Boolean(
        p &&
        !p.deletedAt &&
        p.status === 'active' &&
        p.version === expectation.expectedVersion &&
        (!expectation.assigneeId ||
          p.managerId === expectation.assigneeId ||
          p.members.some((m) => m.userId === expectation.assigneeId)),
      );
    },
  };
  const taskRepo: TaskRepository = {
    find: async (id) => {
      const t = tasks.get(id);
      return t && !t.deletedAt ? clone(t) : null;
    },
    findMany: async (ids) =>
      ids
        .map((id) => tasks.get(id))
        .filter((t): t is Task => Boolean(t && !t.deletedAt))
        .map((t) => clone(t)!),
    findByIdempotency: async (createdBy, key) =>
      clone(
        [...tasks.values()].find(
          (t) => t.createdBy === createdBy && t.idempotencyKey === key,
        ) ?? null,
      ),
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
  const managerChangedEvents: unknown[] = [];
  const taskReviewEvents: unknown[] = [];
  const taskAssignedEvents: unknown[] = [];
  const projectMemberAddedEvents: unknown[] = [];
  return {
    handlers: {
      ListProjects: new ListProjectsHandler(projectViews),
      GetProject: new GetProjectHandler(projectRepo),
      CreateProject: new CreateProjectHandler(
        projectRepo,
        clock,
        ids,
        { run: (fn) => fn() },
        listViewProjector,
      ),
      UpdateProject: new UpdateProjectHandler(
        projectRepo,
        clock,
        { run: (fn) => fn() },
        listViewProjector,
      ),
      ArchiveProject: new ArchiveProjectHandler(
        projectRepo,
        clock,
        { run: (fn) => fn() },
        listViewProjector,
      ),
      RestoreProject: new RestoreProjectHandler(
        projectRepo,
        clock,
        { run: (fn) => fn() },
        listViewProjector,
      ),
      DeleteProject: new DeleteProjectHandler(
        projectRepo,
        clock,
        { run: (fn) => fn() },
        listViewProjector,
      ),
      SetProjectManager: new SetProjectManagerHandler(
        projectRepo,
        clock,
        { run: (fn) => fn() },
        {
          publish: (data) => {
            managerChangedEvents.push(data);
          },
        },
        listViewProjector,
      ),
      ListMembers: new ListMembersHandler(projectRepo),
      AddProjectMember: new AddProjectMemberHandler(
        projectRepo,
        clock,
        { run: (fn) => fn() },
        {
          publish: (data) => {
            projectMemberAddedEvents.push(data);
          },
        },
        listViewProjector,
      ),
      RemoveProjectMember: new RemoveProjectMemberHandler(
        projectRepo,
        taskRepo,
        clock,
        { run: (fn) => fn() },
        listViewProjector,
      ),
      ListTasks: new ListTasksHandler(projectViews, taskViews, projectRepo, taskRepo),
      ListMyTasks: new ListMyTasksHandler(taskViews, projectRepo, taskRepo),
      GetTask: new GetTaskHandler(projectRepo, taskRepo),
      CreateTask: new CreateTaskHandler(
        projectRepo,
        taskRepo,
        clock,
        ids,
        { run: (fn) => fn() },
        {
          publish: (data) => {
            taskAssignedEvents.push(data);
          },
        },
        listViewProjector,
      ),
      UpdateTask: new UpdateTaskHandler(
        projectRepo,
        taskRepo,
        clock,
        { run: (fn) => fn() },
        listViewProjector,
      ),
      ChangeTaskStatus: new ChangeTaskStatusHandler(
        projectRepo,
        taskRepo,
        clock,
        { run: (fn) => fn() },
        {
          publish: (data) => {
            taskReviewEvents.push(data);
          },
        },
        listViewProjector,
      ),
      AssignTask: new AssignTaskHandler(
        projectRepo,
        taskRepo,
        clock,
        { run: (fn) => fn() },
        {
          publish: (data) => {
            taskAssignedEvents.push(data);
          },
        },
        listViewProjector,
      ),
      DeleteTask: new DeleteTaskHandler(
        projectRepo,
        taskRepo,
        clock,
        { run: (fn) => fn() },
        listViewProjector,
      ),
    },
    projects,
    tasks,
    projectViewsMap,
    taskViewsMap,
    projectRepo,
    taskRepo,
    managerChangedEvents,
    taskReviewEvents,
    taskAssignedEvents,
    projectMemberAddedEvents,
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
    await expect(
      handlers.ChangeTaskStatus.execute(
        new ChangeTaskStatusCommand(member, t.id, 'done'),
      ),
    ).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    await expect(
      handlers.ChangeTaskStatus.execute(
        new ChangeTaskStatusCommand(pm, t.id, 'in_progress'),
      ),
    ).rejects.toMatchObject({ code: 'APPROVAL_PENDING' });
    await handlers.ArchiveProject.execute(new ArchiveProjectCommand(pm, p.id));
    await expect(
      handlers.UpdateTask.execute(
        new UpdateTaskCommand(pm, t.id, { title: 'No' }),
      ),
    ).rejects.toMatchObject({ code: 'PROJECT_ARCHIVED' });
  });
  it('publishes project.manager_changed only when the manager actually changes', async () => {
    const { handlers, managerChangedEvents } = setup();
    const admin = actor('admin', 'projects:manage-all');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(admin, {
        key: 'PM',
        name: 'Project',
        managerId: 'pm-1',
      }),
    );
    await handlers.SetProjectManager.execute(
      new SetProjectManagerCommand(admin, p.id, 'pm-1'),
    );
    expect(managerChangedEvents).toHaveLength(0);
    await handlers.SetProjectManager.execute(
      new SetProjectManagerCommand(admin, p.id, 'pm-2'),
    );
    expect(managerChangedEvents).toEqual([
      {
        projectId: p.id,
        typeId: null,
        projectName: 'Project',
        previousManagerId: 'pm-1',
        managerId: 'pm-2',
        key: 'PM',
        status: 'active',
        memberIds: ['pm-1'],
        budgetMinutes: null,
        submittedAt: null,
        entityVersion: 2,
      },
    ]);
  });
  it('batches permissions across projects and locks viewers, inactive and final tasks', async () => {
    const { handlers, tasks, taskViewsMap, projectRepo, taskRepo } = setup();
    const pm = actor('pm');
    const member = actor('member');
    const create = async (key: string) => {
      const project = await handlers.CreateProject.execute(
        new CreateProjectCommand(pm, { key, name: key, managerId: 'pm' }),
      );
      await handlers.AddProjectMember.execute(
        new AddProjectMemberCommand(pm, project.id, member.userId),
      );
      return handlers.CreateTask.execute(
        new CreateTaskCommand(pm, project.id, { title: key, assigneeId: member.userId }),
      );
    };
    const active = await create('ACT');
    const inactive = await create('OLD');
    await handlers.ArchiveProject.execute(new ArchiveProjectCommand(pm, inactive.projectId));
    const projectBatch = jest.spyOn(projectRepo, 'findMany');
    const taskBatch = jest.spyOn(taskRepo, 'findMany');
    const mine = () => handlers.ListMyTasks.execute({ actor: member, filter: {} });
    const list = (user: Actor) => handlers.ListTasks.execute({
      actor: user, projectId: active.projectId, filter: {},
    });
    expect((await mine()).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: active.id, canChangeStatus: true }),
      expect.objectContaining({ id: inactive.id, canChangeStatus: false }),
    ]));
    expect(projectBatch).toHaveBeenCalledTimes(1);
    expect(taskBatch).toHaveBeenCalledTimes(1);
    expect((await list(actor('viewer', 'projects:read-all'))).items[0].canChangeStatus).toBe(false);
    const moved = await handlers.ChangeTaskStatus.execute(
      new ChangeTaskStatusCommand(member, active.id, 'in_progress', active.version),
    );
    const row = taskViewsMap.get(active.id)!;
    row.sourceVersion = active.version;
    for (const page of [await mine(), await list(member)]) {
      expect(page.items.find((item) => item.id === active.id)).toMatchObject({
        version: moved.version, canChangeStatus: true, status: 'in_progress',
      });
    }
    for (const status of ['in_review', 'done'] as const) {
      row.status = status;
      tasks.set(active.id, Task.reconstitute({ ...tasks.get(active.id)!, status }));
      for (const page of [await mine(), await list(pm)]) {
        expect(page.items.find((item) => item.id === active.id)?.canChangeStatus).toBe(false);
      }
    }
  });

  it('ListMyTasksHandler reads assigned tasks scoped by participantIds directly from task_list_view', async () => {
    const { handlers, taskViewsMap } = setup();
    const pm = actor('pm');
    const now = '2026-11-30T00:00:00.000Z';
    taskViewsMap.set(
      't-visible',
      Task.reconstitute({
        id: 't-visible',
        projectId: 'p-105',
        projectKey: 'P105',
        projectName: 'Project 105',
        key: 'P105-1',
        number: 1,
        title: 'Visible task',
        status: 'todo',
        priority: 'medium',
        dueDate: null,
        assigneeId: 'pm',
        assigneeName: null,
        participantIds: ['pm'],
        approval: null,
        updatedAt: now,
        createdAt: now,
        sourceVersion: 1,
      }),
    );
    taskViewsMap.set(
      't-removed-project',
      Task.reconstitute({
        id: 't-removed-project',
        projectId: 'p-old',
        projectKey: 'OLD',
        projectName: 'Removed Project',
        key: 'OLD-1',
        number: 2,
        title: 'Historical task outside participantIds',
        status: 'done',
        priority: 'medium',
        dueDate: null,
        assigneeId: 'pm',
        assigneeName: null,
        participantIds: ['other-pm'],
        approval: null,
        updatedAt: now,
        createdAt: now,
        sourceVersion: 1,
      }),
    );
    const res = await handlers.ListMyTasks.execute({ actor: pm, filter: {} });
    expect(res.items).toHaveLength(1);
    expect(res.items[0].id).toBe('t-visible');
    expect(res.items[0]).not.toHaveProperty('participantIds');
    expect(res.items[0]).not.toHaveProperty('sourceVersion');
  });

  it('publishes task.assigned only on assignment or assignee change (never unassigned, unchanged, or replay)', async () => {
    const { handlers, taskRepo, taskAssignedEvents } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'AS',
        name: 'Assign Project',
        managerId: 'pm',
      }),
    );
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'mem-1'),
    );
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'mem-2'),
    );

    // Create without assignee -> no event
    const unassigned = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, { title: 'Unassigned task' }),
    );
    expect(taskAssignedEvents).toHaveLength(0);

    // Create with assignee + idempotency key -> emits once, replay does not emit
    const assignedAtCreate = await handlers.CreateTask.execute(
      new CreateTaskCommand(
        pm,
        p.id,
        { title: 'Assigned at create', assigneeId: 'mem-1' },
        'create-assigned-key',
      ),
    );
    expect(taskAssignedEvents).toEqual([
      {
        taskId: assignedAtCreate.id,
        projectId: p.id,
        taskTitle: 'Assigned at create',
        typeId: null,
        projectName: 'Assign Project',
        assigneeId: 'mem-1',
        status: 'todo',
        entityVersion: 1,
      },
    ]);
    expect(taskAssignedEvents[0]).not.toHaveProperty('previousAssigneeId');

    await handlers.CreateTask.execute(
      new CreateTaskCommand(
        pm,
        p.id,
        { title: 'Assigned at create', assigneeId: 'mem-1' },
        'create-assigned-key',
      ),
    );
    expect(taskAssignedEvents).toHaveLength(1);

    // Duplicate-key race replay does not emit
    const originalFindIdem = taskRepo.findByIdempotency.bind(taskRepo);
    jest
      .spyOn(taskRepo, 'findByIdempotency')
      .mockResolvedValueOnce(null)
      .mockImplementation(originalFindIdem);
    jest.spyOn(taskRepo, 'create').mockRejectedValueOnce({ code: 11000 });
    await handlers.CreateTask.execute(
      new CreateTaskCommand(
        pm,
        p.id,
        { title: 'Assigned at create', assigneeId: 'mem-1' },
        'create-assigned-key',
      ),
    );
    expect(taskAssignedEvents).toHaveLength(1);

    // Assign null -> mem-1 emits without previousAssigneeId
    await handlers.AssignTask.execute(
      new AssignTaskCommand(pm, unassigned.id, 'mem-1'),
    );
    expect(taskAssignedEvents).toHaveLength(2);
    expect(taskAssignedEvents[1]).toEqual({
      taskId: unassigned.id,
      projectId: p.id,
      taskTitle: 'Unassigned task',
      typeId: null,
      projectName: 'Assign Project',
      assigneeId: 'mem-1',
      status: 'todo',
      entityVersion: 2,
    });
    expect(taskAssignedEvents[1]).not.toHaveProperty('previousAssigneeId');

    // Unchanged mem-1 -> mem-1 does not emit or bump version
    const unchangedView = await handlers.AssignTask.execute(
      new AssignTaskCommand(pm, unassigned.id, 'mem-1'),
    );
    expect(unchangedView.version).toBe(2);
    expect(taskAssignedEvents).toHaveLength(2);

    // Change mem-1 -> mem-2 emits with previousAssigneeId
    await handlers.AssignTask.execute(
      new AssignTaskCommand(pm, unassigned.id, 'mem-2'),
    );
    expect(taskAssignedEvents).toHaveLength(3);
    expect(taskAssignedEvents[2]).toEqual({
      taskId: unassigned.id,
      projectId: p.id,
      taskTitle: 'Unassigned task',
      typeId: null,
      projectName: 'Assign Project',
      assigneeId: 'mem-2',
      previousAssigneeId: 'mem-1',
      status: 'todo',
      entityVersion: 3,
    });

    // Unassign mem-2 -> null saves version 4 and does not emit
    const unassignedAgain = await handlers.AssignTask.execute(
      new AssignTaskCommand(pm, unassigned.id, null),
    );
    expect(unassignedAgain).toMatchObject({ assigneeId: null, version: 4 });
    expect(taskAssignedEvents).toHaveLength(3);

    // Rejected invalid assignee / forbidden does not emit
    await expect(
      handlers.AssignTask.execute(
        new AssignTaskCommand(pm, unassigned.id, 'outsider'),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_ASSIGNEE' });
    await expect(
      handlers.AssignTask.execute(
        new AssignTaskCommand(actor('mem-1'), unassigned.id, 'mem-2'),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(taskAssignedEvents).toHaveLength(3);
  });

  it('publishes project.member_added only when a member is newly added (never on replay or duplicate)', async () => {
    const { handlers, projectMemberAddedEvents } = setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'MB',
        name: 'Member Project',
        managerId: 'pm',
      }),
    );

    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'mem-1', 'add-key-1'),
    );
    expect(projectMemberAddedEvents).toEqual([
      {
        projectId: p.id,
        typeId: null,
        projectName: 'Member Project',
        userId: 'mem-1',
        key: 'MB',
        status: 'active',
        managerId: 'pm',
        memberIds: ['mem-1'],
        budgetMinutes: null,
        submittedAt: null,
        entityVersion: 2,
      },
    ]);

    // Idempotent replay does not emit
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'mem-1', 'add-key-1'),
    );
    expect(projectMemberAddedEvents).toHaveLength(1);

    // Already a member / manager rejects and does not emit
    await expect(
      handlers.AddProjectMember.execute(
        new AddProjectMemberCommand(pm, p.id, 'mem-1', 'other-key'),
      ),
    ).rejects.toMatchObject({ code: 'MEMBER_EXISTS' });
    await expect(
      handlers.AddProjectMember.execute(
        new AddProjectMemberCommand(pm, p.id, 'pm'),
      ),
    ).rejects.toMatchObject({ code: 'MEMBER_EXISTS' });
    expect(projectMemberAddedEvents).toHaveLength(1);

    // Removing and re-adding emits again
    await handlers.RemoveProjectMember.execute(
      new RemoveProjectMemberCommand(pm, p.id, 'mem-1'),
    );
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'mem-1', 'add-key-2'),
    );
    expect(projectMemberAddedEvents).toHaveLength(2);
    expect(projectMemberAddedEvents[1]).toEqual({
      projectId: p.id,
      typeId: null,
      projectName: 'Member Project',
      userId: 'mem-1',
      key: 'MB',
      status: 'active',
      managerId: 'pm',
      memberIds: ['mem-1'],
      budgetMinutes: null,
      submittedAt: null,
      entityVersion: 4,
    });
  });

  it('throws a TransientTransactionError and skips writes/events when lockActiveForTask returns false', async () => {
    const { handlers, projectRepo, taskRepo, tasks, taskAssignedEvents } =
      setup();
    const pm = actor('pm');
    const p = await handlers.CreateProject.execute(
      new CreateProjectCommand(pm, {
        key: 'LK',
        name: 'Lock Project',
        managerId: 'pm',
      }),
    );
    await handlers.AddProjectMember.execute(
      new AddProjectMemberCommand(pm, p.id, 'mem-1'),
    );
    const created = await handlers.CreateTask.execute(
      new CreateTaskCommand(pm, p.id, { title: 'Task 1' }),
    );
    const createSpy = jest.spyOn(taskRepo, 'create');
    const saveSpy = jest.spyOn(taskRepo, 'save');
    jest.spyOn(projectRepo, 'lockActiveForTask').mockResolvedValue(false);

    await expect(
      handlers.CreateTask.execute(
        new CreateTaskCommand(pm, p.id, {
          title: 'Concurrent create',
          assigneeId: 'mem-1',
        }),
      ),
    ).rejects.toMatchObject({
      name: 'ProjectTaskLockConflictError',
      errorLabels: ['TransientTransactionError'],
    });
    expect(createSpy).not.toHaveBeenCalled();

    await expect(
      handlers.AssignTask.execute(
        new AssignTaskCommand(pm, created.id, 'mem-1'),
      ),
    ).rejects.toMatchObject({
      name: 'ProjectTaskLockConflictError',
      errorLabels: ['TransientTransactionError'],
    });
    await expect(
      handlers.UpdateTask.execute(
        new UpdateTaskCommand(pm, created.id, { title: 'Blocked' }),
      ),
    ).rejects.toMatchObject({
      name: 'ProjectTaskLockConflictError',
      errorLabels: ['TransientTransactionError'],
    });
    await expect(
      handlers.ChangeTaskStatus.execute(
        new ChangeTaskStatusCommand(pm, created.id, 'in_progress'),
      ),
    ).rejects.toMatchObject({
      name: 'ProjectTaskLockConflictError',
      errorLabels: ['TransientTransactionError'],
    });
    await expect(
      handlers.DeleteTask.execute(new DeleteTaskCommand(pm, created.id)),
    ).rejects.toMatchObject({
      name: 'ProjectTaskLockConflictError',
      errorLabels: ['TransientTransactionError'],
    });
    expect(saveSpy).not.toHaveBeenCalled();
    expect(tasks.get(created.id)?.assigneeId).toBeNull();
    expect(tasks.get(created.id)?.title).toBe('Task 1');
    expect(tasks.get(created.id)?.deletedAt).toBeNull();
    expect(taskAssignedEvents).toHaveLength(0);
  });

  it('prevents senior managers from joining as PM or member while allowing them to act (SENIOR_MANAGER_NOT_ALLOWED / 503)', async () => {
    const seniorIds = new Set(['sm-target']);
    let rpcError: Error | undefined;
    const authz: AuthorizationCheckerPort = {
      hasPermission: async (userId, permission) => {
        expect(permission).toBe(SENIOR_MANAGER_PERMISSION);
        if (rpcError) throw rpcError;
        return seniorIds.has(userId);
      },
    };
    const {
      handlers,
      projects,
      managerChangedEvents,
      projectMemberAddedEvents,
    } = setup();
    const createProject = new CreateProjectHandler(
      handlers.CreateProject['projects'],
      handlers.CreateProject['clock'],
      handlers.CreateProject['ids'],
      handlers.CreateProject['uow'],
      handlers.CreateProject['listViews'],
      authz,
    );
    const setManager = new SetProjectManagerHandler(
      handlers.SetProjectManager['projects'],
      handlers.SetProjectManager['clock'],
      handlers.SetProjectManager['uow'],
      handlers.SetProjectManager['events'],
      handlers.SetProjectManager['listViews'],
      authz,
    );
    const addMember = new AddProjectMemberHandler(
      handlers.AddProjectMember['projects'],
      handlers.AddProjectMember['clock'],
      handlers.AddProjectMember['uow'],
      handlers.AddProjectMember['events'],
      handlers.AddProjectMember['listViews'],
      authz,
    );

    const smActor = actor(
      'sm-target',
      'projects:create',
      'projects:manage-all',
      SENIOR_MANAGER_PERMISSION,
    );

    // 1. Target is SM -> CreateProject fails before any write
    await expect(
      createProject.execute(
        new CreateProjectCommand(smActor, {
          key: 'SMFAIL',
          name: 'Blocked',
          managerId: 'sm-target',
        }),
      ),
    ).rejects.toMatchObject({ code: 'SENIOR_MANAGER_NOT_ALLOWED' });
    expect(projects.size).toBe(0);

    // 2. SM acting user assigns non-SM manager -> succeeds
    const created = await createProject.execute(
      new CreateProjectCommand(smActor, {
        key: 'SMOK',
        name: 'Allowed',
        managerId: 'pm-1',
      }),
    );
    expect(created.managerId).toBe('pm-1');

    // 3. Target is SM -> AddProjectMember & SetProjectManager reject with SENIOR_MANAGER_NOT_ALLOWED, zero writes/events
    await expect(
      addMember.execute(
        new AddProjectMemberCommand(smActor, created.id, 'sm-target'),
      ),
    ).rejects.toMatchObject({ code: 'SENIOR_MANAGER_NOT_ALLOWED' });
    await expect(
      setManager.execute(
        new SetProjectManagerCommand(smActor, created.id, 'sm-target'),
      ),
    ).rejects.toMatchObject({ code: 'SENIOR_MANAGER_NOT_ALLOWED' });
    expect(projects.get(created.id)!.version).toBe(1);
    expect(projects.get(created.id)!.members).toEqual([]);
    expect(projectMemberAddedEvents).toHaveLength(0);
    expect(managerChangedEvents).toHaveLength(0);

    // 4. SM acting user adds non-SM member and changes PM to non-SM -> succeeds
    await expect(
      addMember.execute(
        new AddProjectMemberCommand(smActor, created.id, 'mem-1'),
      ),
    ).resolves.toMatchObject({ userId: 'mem-1' });
    await expect(
      setManager.execute(
        new SetProjectManagerCommand(smActor, created.id, 'pm-2'),
      ),
    ).resolves.toMatchObject({ managerId: 'pm-2' });

    // 5. Authorization RPC failure -> 503 DEPENDENCY_UNAVAILABLE and zero writes
    rpcError = new ApplicationError(
      'DEPENDENCY_UNAVAILABLE',
      'Authorization down',
    );
    const versionBeforeOutage = projects.get(created.id)!.version;
    await expect(
      createProject.execute(
        new CreateProjectCommand(smActor, {
          key: 'SMOUTAGE',
          name: 'Outage',
          managerId: 'pm-3',
        }),
      ),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    await expect(
      addMember.execute(
        new AddProjectMemberCommand(smActor, created.id, 'mem-2'),
      ),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    await expect(
      setManager.execute(
        new SetProjectManagerCommand(smActor, created.id, 'pm-3'),
      ),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(projects.get(created.id)!.version).toBe(versionBeforeOutage);
    expect(projects.size).toBe(1);
  });
});
