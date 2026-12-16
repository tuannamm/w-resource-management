import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { CommandBus, EventBus } from '@nestjs/cqrs';
import { type ConsumedCommandEnvelope } from '@lib-infrastructure/events';
import { NonRetryableError } from '@lib-infrastructure/rabbitmq';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SetProjectManagerHandler } from '../../application/commands/project-command.handlers';
import { ReassignUserTasksHandler } from '../../application/commands/reassign-user-tasks.handler';
import type {
  ProjectRepository,
  TaskRepository,
} from '../../application/ports/resource.ports';
import { noopListViewProjector } from '../../application/ports/list-views.ports';
import type { ResourceCommandReceipt } from '../../application/ports/resource-command-receipts.port';
import { DomainError } from '../../domain/errors/domain-error';
import { Project } from '../../domain/project/project';
import { Task } from '../../domain/task/task';
import {
  ChangeProjectManagerData,
  ResourceCommandsController,
  ResourceUserData,
  RestoreTaskAssigneesData,
} from './resource-commands.controller';

const now = '2026-12-16T08:00:00.000Z';
const clock = { now: () => now };
const uow = { run: async <T>(work: () => Promise<T>) => work() };
const workflowActor = (permissions: readonly string[] = ['workflows:manage']) => ({
  userId: randomUUID(),
  issuer: 'http://localhost:8081/realms/pm',
  permissions: new Set(permissions),
});

function setup() {
  const oldManagerId = randomUUID(),
    newManagerId = randomUUID(),
    projectId = randomUUID();
  let project = Project.reconstitute({
    id: projectId,
    key: 'WF2',
    name: 'Workflow commands',
    status: 'active',
    managerId: oldManagerId,
    managerAssignedBy: oldManagerId,
    managerAssignedAt: now,
    members: [{ userId: newManagerId, addedBy: oldManagerId, addedAt: now }],
    createdBy: oldManagerId,
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
  });
  const storedTasks = new Map<string, Task>();
  const projects: ProjectRepository = {
    find: jest.fn(async () => Project.reconstitute(project.toSnapshot())),
    findMany: jest.fn(async () => [Project.reconstitute(project.toSnapshot())]),
    findByIdempotency: jest.fn(),
    create: jest.fn(),
    save: jest.fn(async (next) => {
      project = Project.reconstitute(next.toSnapshot());
      return true;
    }),
    lockManager: jest.fn(),
    lockActiveForTask: jest.fn(),
    nextApprovalRevision: jest.fn(async () => 1),
  };
  const tasks: TaskRepository = {
    find: jest.fn(),
    findMany: jest.fn(async (ids: readonly string[]) => ids.flatMap((id) => { const task = storedTasks.get(id); return task ? [Task.reconstitute(task.toSnapshot())] : []; })),
    findByIdempotency: jest.fn(),
    nextNumber: jest.fn(),
    create: jest.fn(),
    countOpen: jest.fn(),
    reassignOpen: jest.fn(),
    save: jest.fn(async (task) => {
      storedTasks.set(task.id, Task.reconstitute(task.toSnapshot()));
      return true;
    }),
  };
  const reader = {
    requireActiveUser: jest.fn(async (_userId: string) => undefined),
    lockManager: jest.fn(async () => undefined),
    managedProjects: jest.fn(async () => ({ items: [] })),
    openTasks: jest.fn(async (userId: string) =>
      [...storedTasks.values()]
        .filter(
          (task) =>
            task.assigneeId === userId &&
            task.status !== 'done' &&
            !task.deletedAt,
        )
        .map((task) => Task.reconstitute(task.toSnapshot())),
    ),
  };
  const managerEvents = { publish: jest.fn(async () => undefined) };
  const taskEvents = { publish: jest.fn(async () => undefined) };
  const authz = { hasPermission: jest.fn(async () => false) };
  const setManager = new SetProjectManagerHandler(
    projects,
    clock,
    uow,
    managerEvents,
    noopListViewProjector,
    authz,
  );
  const reassign = new ReassignUserTasksHandler(
    reader,
    projects,
    tasks,
    clock,
    noopListViewProjector,
    taskEvents,
    uow,
  );
  const commands = {
    execute: jest.fn((command) => setManager.execute(command)),
  };
  const events = { publish: jest.fn(async (_event: unknown) => undefined) };
  const storedReceipts = new Map<string, ResourceCommandReceipt>();
  const receipts = {
    find: jest.fn(async (key: string) => structuredClone(storedReceipts.get(key) ?? null)),
    create: jest.fn(async (receipt: ResourceCommandReceipt) => { storedReceipts.set(receipt.operationKey, structuredClone(receipt)); }),
  };
  const controller = new ResourceCommandsController(
    commands as unknown as CommandBus,
    events as unknown as EventBus,
    reassign,
    reader,
    receipts,
    clock,
  );
  const command: ConsumedCommandEnvelope<ChangeProjectManagerData> = {
    id: randomUUID(),
    pattern: 'resource.change_project_manager',
    version: 1,
    target: 'w-resource-management',
    source: 'w-manage-workflow',
    occurredAt: now,
    correlationId: randomUUID(),
    causationId: randomUUID(),
    actor: { type: 'user', id: randomUUID() },
    data: { projectId, newManagerId, expectedCurrentManagerId: oldManagerId },
  };
  function addTask(status: 'todo' | 'in_review' | 'done' = 'todo') {
    const task = Task.reconstitute({
      id: randomUUID(),
      projectId,
      number: storedTasks.size + 1,
      title: 'Former PM task',
      priority: 'medium',
      labels: [],
      status,
      assigneeId: oldManagerId,
      reporterId: oldManagerId,
      createdBy: oldManagerId,
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    });
    storedTasks.set(task.id, task);
    return task;
  }
  return {
    controller,
    receipts,
    storedReceipts,
    command,
    events,
    commands,
    projects,
    tasks,
    managerEvents,
    taskEvents,
    authz,
    reader,
    oldManagerId,
    newManagerId,
    addTask,
    storedTasks,
    project: () => project,
    replaceProject: (patch: Partial<ReturnType<Project['toSnapshot']>>) => {
      project = Project.reconstitute({ ...project.toSnapshot(), ...patch });
    },
    reassign,
  };
}

describe('resource commands', () => {
  it('registers validated v1 consumed commands and rejects missing or invalid IDs', () => {
    expect(
      Reflect.getMetadata(
        'microservices:pattern',
        ResourceCommandsController.prototype.changeManager,
      ),
    ).toEqual(['resource.change_project_manager']);
    expect(
      Reflect.getMetadata(
        'microservices:pattern',
        ResourceCommandsController.prototype.reassignTasks,
      ),
    ).toEqual(['resource.reassign_user_tasks_to_managers']);
    expect(
      Reflect.getMetadata(
        'microservices:pattern',
        ResourceCommandsController.prototype.restoreTaskAssignees,
      ),
    ).toEqual(['resource.restore_task_assignees']);
    expect(
      validateSync(plainToInstance(ChangeProjectManagerData, {})),
    ).toHaveLength(3);
    expect(
      validateSync(plainToInstance(ResourceUserData, { userId: 'invalid' })),
    ).toHaveLength(1);
  });

  it('changes a PM through shared logic, preserves correlation and causation, and reports alreadyDone on retry', async () => {
    const f = setup();
    await f.controller.changeManager(f.command);
    expect(f.project().managerId).toBe(f.newManagerId);
    expect(f.project().members.map((m) => m.userId)).toEqual([f.oldManagerId]);
    expect(f.managerEvents.publish).toHaveBeenCalledTimes(1);
    expect(f.events.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({
        correlationId: f.command.correlationId,
        causationId: f.command.causationId,
        data: {
          projectId: f.command.data.projectId,
          ok: true,
          alreadyDone: false,
          previousManagerId: f.oldManagerId,
        },
      }),
    );
    f.replaceProject({ status: 'archived' });
    await f.controller.changeManager({ ...f.command, id: randomUUID() });
    expect(f.events.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ok: true, alreadyDone: true }),
      }),
    );
    expect(f.managerEvents.publish).toHaveBeenCalledTimes(1);
    expect(f.projects.save).toHaveBeenCalledTimes(1);
  });

  it('returns MANAGER_CHANGED when the expected manager no longer matches', async () => {
    const f = setup();
    f.command.data.expectedCurrentManagerId = randomUUID();
    await f.controller.changeManager(f.command);
    expect(f.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'MANAGER_CHANGED' }),
        }),
      }),
    );
    expect(f.projects.save).not.toHaveBeenCalled();
  });

  it('rejects nonmembers, senior managers, and locked projects without writing', async () => {
    for (const code of [
      'MEMBER_NOT_FOUND',
      'SENIOR_MANAGER_NOT_ALLOWED',
      'PROJECT_ARCHIVED',
    ]) {
      const f = setup();
      if (code === 'MEMBER_NOT_FOUND')
        f.command.data.newManagerId = randomUUID();
      if (code === 'SENIOR_MANAGER_NOT_ALLOWED')
        f.authz.hasPermission.mockResolvedValue(true);
      if (code === 'PROJECT_ARCHIVED') f.replaceProject({ status: 'archived' });
      await f.controller.changeManager(f.command);
      expect(f.events.publish).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ok: false,
            error: expect.objectContaining({ code }),
          }),
        }),
      );
      expect(f.projects.save).not.toHaveBeenCalled();
    }
  });

  it('lets infrastructure failures throw without reporting a business failure', async () => {
    const f = setup();
    const error = new Error('Mongo unavailable');
    f.commands.execute.mockRejectedValueOnce(error);
    await expect(f.controller.changeManager(f.command)).rejects.toBe(error);
    expect(f.events.publish).not.toHaveBeenCalled();
  });

  it('reassigns former PM open tasks, preserves done tasks, and reports zero on retry', async () => {
    const f = setup();
    const todo = f.addTask(),
      review = f.addTask('in_review'),
      done = f.addTask('done');
    await f.controller.changeManager(f.command);
    const command = { ...f.command, id: randomUUID(), pattern: 'resource.reassign_user_tasks_to_managers', data: { userId: f.oldManagerId } };
    await f.controller.reassignTasks(command);
    expect(f.events.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({
        correlationId: command.correlationId,
        causationId: command.causationId,
        data: { userId: f.oldManagerId, ok: true, reassignedCount: 2, assignments: expect.any(Array) },
      }),
    );
    for (const task of [todo, review])
      expect(f.storedTasks.get(task.id)).toMatchObject({
        assigneeId: f.newManagerId,
        version: 2,
      });
    expect(f.storedTasks.get(done.id)).toMatchObject({
      assigneeId: f.oldManagerId,
      version: 1,
    });
    await f.controller.reassignTasks({ ...command, id: randomUUID() });
    expect(f.events.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: { userId: f.oldManagerId, ok: true, reassignedCount: 0, assignments: [] },
      }),
    );
    expect(f.taskEvents.publish).toHaveBeenCalledTimes(2);
  });

  it('reassigns archived-project tasks and fails before writing if the user is still PM', async () => {
    const f = setup();
    f.addTask();
    await expect(f.reassign.execute(f.oldManagerId)).rejects.toMatchObject({
      code: 'MANAGER_UNCHANGED',
    });
    expect(f.tasks.save).not.toHaveBeenCalled();
    f.replaceProject({ status: 'archived', managerId: f.newManagerId });
    await expect(f.reassign.execute(f.oldManagerId)).resolves.toEqual({
      ok: true,
      reassignedCount: 1,
      assignments: expect.any(Array),
    });
  });

  it('delegates the managed-projects RPC to its reader when authorized and rejects missing permission', async () => {
    const f = setup();
    await expect(
      f.controller.managedProjects(
        { userId: f.oldManagerId },
        workflowActor(),
      ),
    ).resolves.toEqual({ items: [] });
    expect(f.reader.managedProjects).toHaveBeenCalledWith(f.oldManagerId);

    f.reader.managedProjects.mockClear();
    for (const permissions of [
      [],
      ['projects:read-all', 'projects:manage-all'],
    ]) {
      expect(() =>
        f.controller.managedProjects(
          { userId: f.oldManagerId },
          workflowActor(permissions),
        ),
      ).toThrow(
        expect.objectContaining({
          code: 'FORBIDDEN',
        }),
      );
      expect(f.reader.managedProjects).not.toHaveBeenCalled();
    }
  });
  it.each(['change', 'reassign'])(
    'rejects an expired %s command before calling any participant operation',
    async (kind) => {
      const f = setup();
      const expiresAt = '2026-12-16T07:59:59.999Z';
      if (kind === 'change')
        await f.controller.changeManager({
          ...f.command,
          data: { ...f.command.data, expiresAt },
        });
      else
        await f.controller.reassignTasks({
          ...f.command,
          data: { userId: f.oldManagerId, expiresAt },
        });
      expect(f.events.publish).toHaveBeenLastCalledWith(
        expect.objectContaining({
          correlationId: f.command.correlationId,
          causationId: f.command.causationId,
          data: expect.objectContaining({
            ok: false,
            error: expect.objectContaining({ code: 'EXPIRED' }),
          }),
        }),
      );
      expect(f.commands.execute).not.toHaveBeenCalled();
      expect(f.reader.requireActiveUser).not.toHaveBeenCalled();
      expect(f.reader.openTasks).not.toHaveBeenCalled();
      expect(f.reader.lockManager).not.toHaveBeenCalled();
      expect(f.projects.save).not.toHaveBeenCalled();
      expect(f.tasks.save).not.toHaveBeenCalled();
    },
  );

  it('accepts a command exactly at its expiry time', async () => {
    const f = setup();
    await f.controller.changeManager({
      ...f.command,
      data: { ...f.command.data, expiresAt: now },
    });
    expect(f.project().managerId).toBe(f.newManagerId);
    expect(f.reader.requireActiveUser).toHaveBeenCalledWith(f.newManagerId);
  });

  it.each(['not-a-date', '2026-02-31T08:00:00Z', null])(
    'rejects malformed expiresAt %s during DTO validation',
    (expiresAt) => {
      const f = setup();
      expect(
        validateSync(
          plainToInstance(ChangeProjectManagerData, {
            ...f.command.data,
            expiresAt,
          }),
        ),
      ).toHaveLength(1);
      expect(
        validateSync(
          plainToInstance(ResourceUserData, {
            userId: f.oldManagerId,
            expiresAt,
          }),
        ),
      ).toHaveLength(1);
    },
  );

  it('rejects an inactive replacement manager without changing the PM or approval participants', async () => {
    const f = setup();
    f.reader.requireActiveUser.mockRejectedValueOnce(
      new DomainError(
        'MANAGER_INACTIVE',
        'Project manager must be an active user',
      ),
    );
    await f.controller.changeManager(f.command);
    expect(f.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'MANAGER_INACTIVE' }),
        }),
      }),
    );
    expect(f.commands.execute).not.toHaveBeenCalled();
    expect(f.managerEvents.publish).not.toHaveBeenCalled();
    expect(f.project().managerId).toBe(f.oldManagerId);
  });

  it('checks all target PMs before reassigning any task', async () => {
    const f = setup();
    const first = f.addTask();
    f.replaceProject({ managerId: f.newManagerId });
    const secondProject = Project.reconstitute({
      ...f.project().toSnapshot(),
      id: randomUUID(),
      key: 'OTHER',
      managerId: randomUUID(),
    });
    const second = Task.reconstitute({
      ...first.toSnapshot(),
      id: randomUUID(),
      projectId: secondProject.id,
    });
    f.storedTasks.set(second.id, second);
    f.projects.findMany = jest.fn(async () => [f.project(), secondProject]);
    f.reader.requireActiveUser.mockImplementation(async (userId) => {
      if (userId === secondProject.managerId)
        throw new DomainError(
          'MANAGER_INACTIVE',
          'Project manager must be an active user',
        );
    });
    await f.controller.reassignTasks({
      ...f.command,
      data: { userId: f.oldManagerId },
    });
    expect(f.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'MANAGER_INACTIVE' }),
        }),
      }),
    );
    expect(f.tasks.save).not.toHaveBeenCalled();
    expect(f.reader.lockManager).not.toHaveBeenCalled();
    expect(f.taskEvents.publish).not.toHaveBeenCalled();
  });
  it('returns the original assignee snapshots for every reassigned task', async () => {
    const f = setup(); const task = f.addTask();
    f.replaceProject({ managerId: f.newManagerId });
    await expect(f.reassign.execute(f.oldManagerId)).resolves.toEqual({ ok: true, reassignedCount: 1,
      assignments: [{ taskId: task.id, previousAssigneeId: f.oldManagerId, newAssigneeId: f.newManagerId }] });
  });

  it('restores only open tasks still assigned to the recorded new assignee, and records skips', async () => {
    const f = setup();
    const eligible = f.addTask('in_review'), closed = f.addTask('done'), moved = f.addTask();
    f.storedTasks.set(eligible.id, Task.reconstitute({ ...eligible.toSnapshot(), assigneeId: f.newManagerId }));
    f.storedTasks.set(closed.id, Task.reconstitute({ ...closed.toSnapshot(), assigneeId: f.newManagerId }));
    const missingId = randomUUID();
    const assignments = [eligible.id, closed.id, moved.id, missingId].map((taskId) => ({ taskId, previousAssigneeId: f.oldManagerId, newAssigneeId: f.newManagerId }));
    await expect(f.reassign.restore(assignments)).resolves.toEqual({ ok: true, restored: [eligible.id], skipped: [
      { taskId: closed.id, reason: 'TASK_CLOSED' }, { taskId: moved.id, reason: 'ASSIGNEE_CHANGED' }, { taskId: missingId, reason: 'TASK_NOT_FOUND' },
    ] });
    expect(f.storedTasks.get(eligible.id)).toMatchObject({ assigneeId: f.oldManagerId, version: 2 });
    expect(f.taskEvents.publish).toHaveBeenCalledTimes(1);
    expect(f.reader.requireActiveUser).not.toHaveBeenCalled();
    await expect(f.reassign.restore([assignments[0]])).resolves.toEqual({ ok: true, restored: [], skipped: [{ taskId: eligible.id, reason: 'ASSIGNEE_CHANGED' }] });
    expect(f.tasks.save).toHaveBeenCalledTimes(1);
  });

  it('validates restoration snapshots and rejects duplicate task IDs and malformed compensation flags', () => {
    const f = setup(); const assignment = { taskId: randomUUID(), previousAssigneeId: f.oldManagerId, newAssigneeId: f.newManagerId };
    expect(validateSync(plainToInstance(RestoreTaskAssigneesData, { assignments: [assignment] }))).toHaveLength(0);
    for (const assignments of [null, [assignment, assignment], [{ ...assignment, taskId: 'invalid' }], [{ taskId: assignment.taskId }]])
      expect(validateSync(plainToInstance(RestoreTaskAssigneesData, { assignments })).length).toBeGreaterThan(0);
    expect(validateSync(plainToInstance(ChangeProjectManagerData, { ...f.command.data, allowInactiveManager: 'true' }))).toHaveLength(1);
  });

  it('expires restoration before task reads and records an EXPIRED receipt when operationKey is present', async () => {
    const f = setup();
    await f.controller.restoreTaskAssignees({ ...f.command, pattern: 'resource.restore_task_assignees', data: { assignments: [], expiresAt: '2020-01-01T00:00:00Z', operationKey: 'expired' } });
    expect(f.events.publish).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ ok: false, error: expect.objectContaining({ code: 'EXPIRED' }) }) }));
    expect(f.tasks.findMany).not.toHaveBeenCalled();
    expect(f.receipts.create).toHaveBeenCalledWith({
      operationKey: 'expired',
      command: 'resource.restore_task_assignees',
      resultPayload: {
        ok: false,
        error: { code: 'EXPIRED', message: 'Command has expired' },
      },
      createdAt: now,
    });
  });

  it('permits an inactive previous PM only with the compensation flag, preserving the other guards', async () => {
    for (const failure of [undefined, 'MANAGER_CHANGED', 'MEMBER_NOT_FOUND', 'EXPIRED']) {
      const f = setup();
      f.reader.requireActiveUser.mockRejectedValue(new DomainError('MANAGER_INACTIVE', 'Inactive'));
      const data = { ...f.command.data, allowInactiveManager: true, expiresAt: now };
      if (failure === 'MANAGER_CHANGED') data.expectedCurrentManagerId = randomUUID();
      if (failure === 'MEMBER_NOT_FOUND') data.newManagerId = randomUUID();
      if (failure === 'EXPIRED') data.expiresAt = '2020-01-01T00:00:00Z';
      await f.controller.changeManager({ ...f.command, data });
      expect(f.events.publish).toHaveBeenCalledWith(expect.objectContaining({ data: failure
        ? expect.objectContaining({ ok: false, error: expect.objectContaining({ code: failure }) })
        : expect.objectContaining({ ok: true, alreadyDone: false }) }));
      expect(f.reader.requireActiveUser).not.toHaveBeenCalled();
    }
  });

  it.each(['manager', 'reassign', 'restore'])('replays the original %s receipt after a lost result and after expiry with new attempt correlation', async (kind) => {
    const f = setup(); const task = f.addTask(); const operationKey = randomUUID();
    let command: ConsumedCommandEnvelope<any> = { ...f.command, data: { ...f.command.data, operationKey, expiresAt: now } };
    let execute = (value: ConsumedCommandEnvelope<any>) => f.controller.changeManager(value);
    if (kind === 'reassign') {
      f.replaceProject({ managerId: f.newManagerId });
      command = { ...command, pattern: 'resource.reassign_user_tasks_to_managers', data: { userId: f.oldManagerId, operationKey, expiresAt: now } };
      execute = (value) => f.controller.reassignTasks(value);
    }
    if (kind === 'restore') {
      f.storedTasks.set(task.id, Task.reconstitute({ ...task.toSnapshot(), assigneeId: f.newManagerId }));
      command = { ...command, pattern: 'resource.restore_task_assignees', data: { operationKey, expiresAt: now, assignments: [{ taskId: task.id, previousAssigneeId: f.oldManagerId, newAssigneeId: f.newManagerId }] } };
      execute = (value) => f.controller.restoreTaskAssignees(value);
    }
    await execute(command);
    const original = f.storedReceipts.get(operationKey)!.resultPayload;
    f.events.publish.mockClear(); f.reader.requireActiveUser.mockClear();
    const attempts = [now, '2020-01-01T00:00:00Z'];
    for (const expiresAt of attempts) {
      const replay = { ...command, id: randomUUID(), causationId: randomUUID(), data: { ...command.data, expiresAt } };
      await execute(replay);
      expect(f.events.publish).toHaveBeenLastCalledWith(expect.objectContaining({ correlationId: command.correlationId, causationId: replay.causationId, data: original }));
    }
    expect(f.receipts.create).toHaveBeenCalledTimes(1);
    expect(f.reader.requireActiveUser).not.toHaveBeenCalled();
    expect(f.tasks.save).toHaveBeenCalledTimes(kind === 'manager' ? 0 : 1);
    if (kind === 'manager') expect(original).toMatchObject({ alreadyDone: false, previousManagerId: f.oldManagerId });
    if (kind === 'reassign') expect(original).toMatchObject({ assignments: [{ taskId: task.id, previousAssigneeId: f.oldManagerId, newAssigneeId: f.newManagerId }] });
    if (kind === 'restore') expect(original).toMatchObject({ restored: [task.id], skipped: [] });
  });

  it.each(['', '   ', null, 123])(
    'rejects invalid operationKey %p across all command DTOs',
    (operationKey) => {
      const f = setup();
      expect(
        validateSync(
          plainToInstance(ChangeProjectManagerData, {
            ...f.command.data,
            operationKey,
          }),
        ),
      ).toHaveLength(1);
      expect(
        validateSync(
          plainToInstance(ResourceUserData, {
            userId: f.oldManagerId,
            operationKey,
          }),
        ),
      ).toHaveLength(1);
      expect(
        validateSync(
          plainToInstance(RestoreTaskAssigneesData, {
            assignments: [],
            operationKey,
          }),
        ),
      ).toHaveLength(1);
    },
  );

  it('throws NonRetryableError when an operationKey is reused for a different command pattern', async () => {
    const f = setup();
    const operationKey = randomUUID();
    await f.controller.changeManager({
      ...f.command,
      data: { ...f.command.data, operationKey },
    });
    f.events.publish.mockClear();
    await expect(
      f.controller.reassignTasks({
        ...f.command,
        id: randomUUID(),
        causationId: randomUUID(),
        pattern: 'resource.reassign_user_tasks_to_managers',
        data: { userId: f.oldManagerId, operationKey },
      }),
    ).rejects.toThrow(new NonRetryableError('operation-key-conflict'));
    expect(f.events.publish).not.toHaveBeenCalled();
    expect(f.tasks.save).not.toHaveBeenCalled();
  });

  it('does not read or write receipts when operationKey is omitted', async () => {
    const f = setup();
    await f.controller.changeManager(f.command);
    expect(f.receipts.find).not.toHaveBeenCalled();
    expect(f.receipts.create).not.toHaveBeenCalled();
  });

  it('persists a unique EXPIRED receipt and replays EXPIRED on later attempts with the same operationKey, while omitting receipts without operationKey', async () => {
    const f = setup();
    await f.controller.changeManager({
      ...f.command,
      data: {
        ...f.command.data,
        expiresAt: '2026-12-16T07:59:59.999Z',
      },
    });
    expect(f.receipts.create).not.toHaveBeenCalled();

    const operationKey = randomUUID();
    await f.controller.changeManager({
      ...f.command,
      data: {
        ...f.command.data,
        operationKey,
        expiresAt: '2026-12-16T07:59:59.999Z',
      },
    });
    expect(f.events.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ok: false,
          error: expect.objectContaining({ code: 'EXPIRED' }),
        }),
      }),
    );
    expect(f.receipts.create).toHaveBeenCalledTimes(1);
    expect(f.storedReceipts.get(operationKey)?.resultPayload).toEqual({
      projectId: f.command.data.projectId,
      ok: false,
      error: { code: 'EXPIRED', message: 'Command has expired' },
    });

    const retry = {
      ...f.command,
      id: randomUUID(),
      causationId: randomUUID(),
      data: { ...f.command.data, operationKey, expiresAt: now },
    };
    await f.controller.changeManager(retry);
    expect(f.events.publish).toHaveBeenLastCalledWith(
      expect.objectContaining({
        correlationId: f.command.correlationId,
        causationId: retry.causationId,
        data: {
          projectId: f.command.data.projectId,
          ok: false,
          error: { code: 'EXPIRED', message: 'Command has expired' },
        },
      }),
    );
    expect(f.commands.execute).not.toHaveBeenCalled();
    expect(f.projects.save).not.toHaveBeenCalled();
    expect(f.receipts.create).toHaveBeenCalledTimes(1);
  });

  it('handles empty restore batches and skips tasks whose project is missing', async () => {
    const f = setup();
    await expect(f.reassign.restore([])).resolves.toEqual({
      ok: true,
      restored: [],
      skipped: [],
    });
    const orphan = Task.reconstitute({
      ...f.addTask('todo').toSnapshot(),
      projectId: randomUUID(),
      assigneeId: f.newManagerId,
    });
    f.storedTasks.set(orphan.id, orphan);
    await expect(
      f.reassign.restore([
        {
          taskId: orphan.id,
          previousAssigneeId: f.oldManagerId,
          newAssigneeId: f.newManagerId,
        },
      ]),
    ).resolves.toEqual({
      ok: true,
      restored: [],
      skipped: [{ taskId: orphan.id, reason: 'PROJECT_NOT_FOUND' }],
    });
    expect(f.tasks.save).not.toHaveBeenCalled();
  });

});
