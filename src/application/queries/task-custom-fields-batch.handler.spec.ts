import type { Actor } from '../../domain/project/project-access';
import { Project } from '../../domain/project/project';
import { Task } from '../../domain/task/task';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import { GetTaskCustomFieldsBatchHandler } from './task-query.handlers';
import { GetTaskCustomFieldsBatchQuery } from './task.queries';

const now = '2026-12-14T00:00:00.000Z';

function makeProject(
  id: string,
  managerId: string,
  memberIds: string[] = [],
  deletedAt: string | null = null,
): Project {
  return Project.reconstitute({
    id,
    key: `DX-${id.toUpperCase()}`,
    name: `dx-project-${id}`,
    status: 'active',
    managerId,
    managerAssignedBy: managerId,
    managerAssignedAt: now,
    members: memberIds.map((userId) => ({
      userId,
      addedBy: managerId,
      addedAt: now,
    })),
    createdBy: managerId,
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt,
  });
}

function makeTask(
  id: string,
  projectId: string,
  overrides: {
    typeId?: string;
    schemaVersion?: number;
    customFields?: Record<string, string | number | boolean | string[]>;
    deletedAt?: string | null;
  } = {},
): Task {
  return Task.reconstitute({
    id,
    projectId,
    ...(overrides.typeId !== undefined ? { typeId: overrides.typeId } : {}),
    ...(overrides.schemaVersion !== undefined
      ? { schemaVersion: overrides.schemaVersion }
      : {}),
    ...(overrides.customFields !== undefined
      ? { customFields: overrides.customFields }
      : {}),
    number: 1,
    title: `dx-task-${id}`,
    status: 'todo',
    priority: 'medium',
    assigneeId: null,
    reporterId: 'dx-reporter',
    labels: [],
    createdBy: 'dx-reporter',
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: overrides.deletedAt ?? null,
  });
}

function setup(seededProjects: Project[], seededTasks: Task[]) {
  const projectMap = new Map(seededProjects.map((project) => [project.id, project]));
  const taskMap = new Map(seededTasks.map((task) => [task.id, task]));
  const projectFindManyCalls: string[][] = [];
  const taskFindManyCalls: string[][] = [];

  const projects: ProjectRepository = {
    find: async (id) => {
      const project = projectMap.get(id);
      return project && !project.deletedAt ? project : null;
    },
    findMany: async (ids) => {
      projectFindManyCalls.push([...ids]);
      return ids
        .map((id) => projectMap.get(id))
        .filter((project): project is Project => Boolean(project && !project.deletedAt));
    },
    findByIdempotency: async () => null,
    create: async () => undefined,
    save: async () => true,
    lockManager: async () => true,
    lockActiveForTask: async () => true,
    nextApprovalRevision: async () => 1,
  };

  const tasks: TaskRepository = {
    find: async (id) => {
      const task = taskMap.get(id);
      return task && !task.deletedAt ? task : null;
    },
    findMany: async (ids) => {
      taskFindManyCalls.push([...ids]);
      return ids
        .map((id) => taskMap.get(id))
        .filter((task): task is Task => Boolean(task && !task.deletedAt));
    },
    findByIdempotency: async () => null,
    nextNumber: async () => 1,
    create: async () => undefined,
    save: async () => true,
    countOpen: async () => 0,
    reassignOpen: async () => 0,
  };

  return {
    handler: new GetTaskCustomFieldsBatchHandler(projects, tasks),
    projects,
    tasks,
    projectFindManyCalls,
    taskFindManyCalls,
  };
}

describe('GetTaskCustomFieldsBatchHandler', () => {
  it('returns visible tasks in one task query and one deduplicated project query', async () => {
    const managerProject = makeProject('dx-p-mgr', 'dx-actor', ['dx-other']);
    const memberProject = makeProject('dx-p-mem', 'dx-owner', ['dx-actor']);
    const t1 = makeTask('dx-t1', managerProject.id, {
      typeId: 'dx-type-1',
      schemaVersion: 3,
      customFields: { sev: 'high', tags: ['a', 'b'] },
    });
    const t2 = makeTask('dx-t2', managerProject.id, {
      typeId: 'dx-type-1',
      schemaVersion: 2,
      customFields: { sev: 'low' },
    });
    const t3 = makeTask('dx-t3', memberProject.id);

    const { handler, taskFindManyCalls, projectFindManyCalls } = setup(
      [managerProject, memberProject],
      [t1, t2, t3],
    );

    const actor: Actor = { userId: 'dx-actor', permissions: new Set() };
    const result = await handler.execute(
      new GetTaskCustomFieldsBatchQuery(actor, [t1.id, t2.id, t3.id]),
    );

    expect(taskFindManyCalls).toEqual([[t1.id, t2.id, t3.id]]);
    expect(projectFindManyCalls).toEqual([[managerProject.id, memberProject.id]]);
    expect(result.items).toEqual([
      {
        taskId: t1.id,
        typeId: 'dx-type-1',
        schemaVersion: 3,
        customFields: { sev: 'high', tags: ['a', 'b'] },
      },
      {
        taskId: t2.id,
        typeId: 'dx-type-1',
        schemaVersion: 2,
        customFields: { sev: 'low' },
      },
      {
        taskId: t3.id,
        typeId: null,
        schemaVersion: null,
        customFields: {},
      },
    ]);
  });

  it('silently omits tasks in projects the actor cannot see, unless read-all or manage-all is present', async () => {
    const visibleProject = makeProject('dx-p-vis', 'dx-owner', ['dx-actor']);
    const hiddenProject = makeProject('dx-p-hid', 'dx-owner', ['dx-someone-else']);
    const visibleTask = makeTask('dx-t-vis', visibleProject.id, {
      typeId: 'dx-type-1',
      schemaVersion: 1,
      customFields: { env: 'prod' },
    });
    const hiddenTask = makeTask('dx-t-hid', hiddenProject.id, {
      typeId: 'dx-type-1',
      schemaVersion: 1,
      customFields: { secret: 'hidden' },
    });

    const { handler } = setup(
      [visibleProject, hiddenProject],
      [visibleTask, hiddenTask],
    );

    const plainActor: Actor = { userId: 'dx-actor', permissions: new Set() };
    await expect(
      handler.execute(
        new GetTaskCustomFieldsBatchQuery(plainActor, [visibleTask.id, hiddenTask.id]),
      ),
    ).resolves.toEqual({
      items: [
        {
          taskId: visibleTask.id,
          typeId: 'dx-type-1',
          schemaVersion: 1,
          customFields: { env: 'prod' },
        },
      ],
    });

    for (const permission of ['projects:read-all', 'projects:manage-all']) {
      const privilegedActor: Actor = {
        userId: 'dx-outsider',
        permissions: new Set([permission]),
      };
      const res = await handler.execute(
        new GetTaskCustomFieldsBatchQuery(privilegedActor, [visibleTask.id, hiddenTask.id]),
      );
      expect(res.items.map((item) => item.taskId)).toEqual([
        visibleTask.id,
        hiddenTask.id,
      ]);
    }
  });

  it('silently omits soft-deleted tasks and tasks belonging to soft-deleted projects', async () => {
    const activeProject = makeProject('dx-p-act', 'dx-actor');
    const deletedProject = makeProject('dx-p-del', 'dx-actor', [], now);
    const liveTask = makeTask('dx-t-live', activeProject.id, {
      typeId: 'dx-type-1',
      schemaVersion: 2,
      customFields: { ok: true },
    });
    const deletedTask = makeTask('dx-t-del', activeProject.id, {
      typeId: 'dx-type-1',
      schemaVersion: 2,
      customFields: { gone: true },
      deletedAt: now,
    });
    const taskInDeletedProject = makeTask('dx-t-orphan', deletedProject.id, {
      typeId: 'dx-type-1',
      schemaVersion: 2,
      customFields: { orphan: true },
    });

    const { handler } = setup(
      [activeProject, deletedProject],
      [liveTask, deletedTask, taskInDeletedProject],
    );

    // Even if a custom repo returned a deleted task/project, handler-level checks also exclude them.
    const adminActor: Actor = {
      userId: 'dx-actor',
      permissions: new Set(['projects:read-all', 'projects:manage-all']),
    };
    await expect(
      handler.execute(
        new GetTaskCustomFieldsBatchQuery(adminActor, [
          liveTask.id,
          deletedTask.id,
          taskInDeletedProject.id,
        ]),
      ),
    ).resolves.toEqual({
      items: [
        {
          taskId: liveTask.id,
          typeId: 'dx-type-1',
          schemaVersion: 2,
          customFields: { ok: true },
        },
      ],
    });

    // Also verify explicit handler guard if a repository returns deleted records directly.
    const unfilteringHandler = new GetTaskCustomFieldsBatchHandler(
      {
        find: async () => deletedProject,
        findMany: async () => [deletedProject],
        findByIdempotency: async () => null,
        create: async () => undefined,
        save: async () => true,
        lockManager: async () => true,
        lockActiveForTask: async () => true,
        nextApprovalRevision: async () => 1,
      },
      {
        find: async () => deletedTask,
        findMany: async () => [deletedTask, taskInDeletedProject],
        findByIdempotency: async () => null,
        nextNumber: async () => 1,
        create: async () => undefined,
        save: async () => true,
        countOpen: async () => 0,
        reassignOpen: async () => 0,
      },
    );
    await expect(
      unfilteringHandler.execute(
        new GetTaskCustomFieldsBatchQuery(adminActor, [
          deletedTask.id,
          taskInDeletedProject.id,
        ]),
      ),
    ).resolves.toEqual({ items: [] });
  });

  it('silently omits unknown ids and skips project lookup when no tasks match', async () => {
    const project = makeProject('dx-p-1', 'dx-actor');
    const knownTask = makeTask('dx-t-known', project.id, {
      typeId: 'dx-type-1',
      schemaVersion: 1,
      customFields: { k: 'v' },
    });

    const { handler, projectFindManyCalls } = setup([project], [knownTask]);
    const actor: Actor = { userId: 'dx-actor', permissions: new Set() };

    await expect(
      handler.execute(
        new GetTaskCustomFieldsBatchQuery(actor, ['dx-unknown-1', knownTask.id, 'dx-unknown-2']),
      ),
    ).resolves.toEqual({
      items: [
        {
          taskId: knownTask.id,
          typeId: 'dx-type-1',
          schemaVersion: 1,
          customFields: { k: 'v' },
        },
      ],
    });
    expect(projectFindManyCalls).toHaveLength(1);

    await expect(
      handler.execute(
        new GetTaskCustomFieldsBatchQuery(actor, ['dx-missing-1', 'dx-missing-2']),
      ),
    ).resolves.toEqual({ items: [] });
    expect(projectFindManyCalls).toHaveLength(1);
  });
});
