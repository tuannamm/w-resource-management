import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { createResourceTestIndexes } from './index-specs';
import { TASK_TYPE_ID } from './helpers/types';
import { Task } from '../src/domain/task/task';
import { Project } from '../src/domain/project/project';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { CqrsModule, EventBus } from '@nestjs/cqrs';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
} from '@lib-infrastructure/database';
import {
  CommandPublishModule,
  EventPublishModule,
  OUTBOX_COLLECTION,
} from '@lib-infrastructure/events';
import type { Connection } from 'mongoose';
import { RemoveProjectMemberCommand } from '../src/application/commands/member.commands';
import {
  AssignTaskCommand,
  CreateTaskCommand,
} from '../src/application/commands/task.commands';
import type {
  ProjectRepository,
  TaskRepository,
} from '../src/application/ports/resource.ports';
import {
  CreateApprovalRequestCommand,
  UpdateParticipantsCommand,
} from '../src/infrastructure/commands';
import { RESOURCE_INTEGRATION_EVENTS } from '../src/infrastructure/events';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import {
  NestAssignTaskHandler,
  NestCreateTaskHandler,
  NestRemoveProjectMemberHandler,
} from '../src/presentation/cqrs/resource.handlers';

describe('SF2 regression: concurrent remove-member vs assign-task / create-task write-skew race (real Mongo rs0)', () => {
  let testingModule: TestingModule;
  let connection: Connection;
  let uow: UnitOfWork;
  let projects: MongoProjectRepository;
  let tasks: MongoTaskRepository;
  let eventBus: EventBus;

  const originalEnv = {
    MONGODB_URI: process.env.MONGODB_URI,
    SERVICE_NAME: process.env.SERVICE_NAME,
    RABBITMQ_URI: process.env.RABBITMQ_URI,
    RABBITMQ_QUEUE: process.env.RABBITMQ_QUEUE,
  };

  beforeAll(async () => {
    const uri = new URL(requireTestEnv('W1_MONGO_URI'));
    uri.pathname = `/sf2_assign_member_race_${randomUUID().replaceAll('-', '')}`;
    Object.assign(process.env, {
      MONGODB_URI: uri.toString(),
      SERVICE_NAME: 'w-resource-management',
      RABBITMQ_URI:
        requireTestEnv('RESOURCE_INTEGRATION_RABBITMQ_URI'),
      RABBITMQ_QUEUE: `sf2-assign-race-${randomUUID().slice(0, 8)}`,
    });

    testingModule = await Test.createTestingModule({
      imports: [
        CqrsModule.forRoot(),
        DatabaseModule,
        EventPublishModule.forRoot({ relay: { intervalMs: 60_000 } }),
        EventPublishModule.forFeature(RESOURCE_INTEGRATION_EVENTS),
        CommandPublishModule.forFeature([
          CreateApprovalRequestCommand,
          UpdateParticipantsCommand,
        ]),
      ],
    }).compile();
    await testingModule.init();

    connection = testingModule.get(getDatabaseConnectionToken());
    uow = testingModule.get(UnitOfWork);
    eventBus = testingModule.get(EventBus);
    projects = new MongoProjectRepository(connection, uow);
    tasks = new MongoTaskRepository(connection, uow);
    await createResourceTestIndexes(connection);
    await connection
      .db!.createCollection(OUTBOX_COLLECTION)
      .catch(() => undefined);
  }, 30_000);

  afterAll(async () => {
    try {
      await connection?.dropDatabase();
    } finally {
      await testingModule?.close();
      for (const [key, value] of Object.entries(originalEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  async function seed() {
    await connection.collection(OUTBOX_COLLECTION).deleteMany({});
    await connection.collection('project_list_view').deleteMany({});
    await connection.collection('task_list_view').deleteMany({});
    await connection.collection('tasks').deleteMany({});
    await connection.collection('task_counters').deleteMany({});
    await connection.collection('projects').deleteMany({});

    const projectId = randomUUID();
    const taskId = randomUUID();
    const pmId = randomUUID();
    const memberId = randomUUID();
    const now = '2026-12-09T09:00:00.000Z';

    await projects.create(
      Project.reconstitute({
        id: projectId,
        key: 'SF2',
        name: 'Write Skew Race',
        status: 'active',
        managerId: pmId,
        managerAssignedBy: pmId,
        managerAssignedAt: now,
        members: [{ userId: memberId, addedBy: pmId, addedAt: now }],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }) as Project,
    );

    await tasks.create(
      Task.reconstitute({
        id: taskId,
        projectId,
        number: 1,
        title: 'Race Task',
        status: 'todo',
        priority: 'medium',
        assigneeId: null,
        reporterId: pmId,
        labels: [],
        createdBy: pmId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }) as Task,
    );

    return { projectId, taskId, pmId, memberId, now };
  }

  function wrapProjectBarrier(
    repo: ProjectRepository,
    hook: 'afterFirstFind' | 'beforeFirstSave' | 'afterFirstSave',
    onWriteConflict?: () => void,
  ) {
    let signalReached!: () => void;
    let releaseBarrier!: () => void;
    const reached = new Promise<void>((resolve) => {
      signalReached = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    let findCalls = 0;
    let saveCalls = 0;

    const wrapped: ProjectRepository = {
      find: async (id) => {
        const result = await repo.find(id);
        findCalls += 1;
        if (hook === 'afterFirstFind' && findCalls === 1) {
          signalReached();
          await gate;
        }
        return result;
      },
      findMany: (ids) => repo.findMany(ids),
      findByIdempotency: (actorId, key) => repo.findByIdempotency(actorId, key),
      create: (project) => repo.create(project),
      save: async (project, expectedVersion) => {
        saveCalls += 1;
        if (hook === 'beforeFirstSave' && saveCalls === 1) {
          signalReached();
          await gate;
        }
        const ok = await repo.save(project, expectedVersion);
        if (hook === 'afterFirstSave' && saveCalls === 1) {
          signalReached();
          await gate;
        }
        return ok;
      },
      nextApprovalRevision: (id) => repo.nextApprovalRevision(id),
      lockManager: (projectId, expectedManagerId) =>
        repo.lockManager(projectId, expectedManagerId),
      lockActiveForTask: async (projectId, expectation) => {
        try {
          return await repo.lockActiveForTask(projectId, expectation);
        } catch (error) {
          onWriteConflict?.();
          throw error;
        }
      },
    };

    return {
      repo: wrapped,
      reached,
      release: releaseBarrier,
      findCount: () => findCalls,
      saveCount: () => saveCalls,
    };
  }

  it('Order 1: assign-task pauses after reading member, remove-member commits first -> assign-task retries and rejects with INVALID_ASSIGNEE (never assigns or emits task.assigned)', async () => {
    const { projectId, taskId, pmId, memberId, now } = await seed();
    const pm = { userId: pmId, permissions: new Set<string>() };
    const barrier = wrapProjectBarrier(projects, 'afterFirstFind');

    const assignHandler = new NestAssignTaskHandler(
      barrier.repo,
      tasks,
      { now: () => now },
      uow,
      eventBus,
    );
    const removeHandler = new NestRemoveProjectMemberHandler(
      projects,
      tasks,
      { now: () => now },
      uow,
    );

    const pendingAssign = assignHandler.execute(
      new AssignTaskCommand(pm, taskId, memberId),
    );
    await barrier.reached;

    await expect(
      removeHandler.execute(
        new RemoveProjectMemberCommand(pm, projectId, memberId),
      ),
    ).resolves.toEqual({ reassignedTaskCount: 0 });

    barrier.release();
    await expect(pendingAssign).rejects.toMatchObject({
      code: 'INVALID_ASSIGNEE',
    });

    expect(barrier.findCount()).toBeGreaterThanOrEqual(2);
    const finalProject = await projects.find(projectId);
    expect(finalProject?.members.some((m) => m.userId === memberId)).toBe(
      false,
    );
    expect(finalProject?.version).toBe(2);
    expect(finalProject).not.toHaveProperty('taskLockSeq');
    expect(await tasks.find(taskId)).toMatchObject({
      assigneeId: null,
      version: 1,
    });
    expect(
      await connection
        .collection(OUTBOX_COLLECTION)
        .countDocuments({ routingKey: 'task.assigned' }),
    ).toBe(0);
  }, 30_000);

  it('Order 2a: remove-member pauses after countOpen before saving, assign-task commits first -> remove-member hits WriteConflict on project lock, retries, and rejects with MEMBER_HAS_TASKS', async () => {
    const { projectId, taskId, pmId, memberId, now } = await seed();
    const pm = { userId: pmId, permissions: new Set<string>() };
    const barrier = wrapProjectBarrier(projects, 'beforeFirstSave');

    const removeHandler = new NestRemoveProjectMemberHandler(
      barrier.repo,
      tasks,
      { now: () => now },
      uow,
    );
    const assignHandler = new NestAssignTaskHandler(
      projects,
      tasks,
      { now: () => now },
      uow,
      eventBus,
    );

    const pendingRemove = removeHandler.execute(
      new RemoveProjectMemberCommand(pm, projectId, memberId),
    );
    await barrier.reached;

    const assigned = await assignHandler.execute(
      new AssignTaskCommand(pm, taskId, memberId),
    );
    expect(assigned.assigneeId).toBe(memberId);

    barrier.release();
    await expect(pendingRemove).rejects.toMatchObject({
      code: 'MEMBER_HAS_TASKS',
      details: { openTaskCount: 1 },
    });

    expect(barrier.findCount()).toBeGreaterThanOrEqual(2);
    const finalProject = await projects.find(projectId);
    expect(finalProject?.members.some((m) => m.userId === memberId)).toBe(true);
    expect(finalProject?.version).toBe(1);
    expect(finalProject).not.toHaveProperty('taskLockSeq');
    expect(await tasks.find(taskId)).toMatchObject({
      assigneeId: memberId,
      version: 2,
    });
    const outboxRows = await connection
      .collection(OUTBOX_COLLECTION)
      .find({ routingKey: 'task.assigned' })
      .toArray();
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0].envelope.data).toMatchObject({
      taskId,
      projectId,
      assigneeId: memberId,
    });
  }, 30_000);

  it('Order 2b: remove-member holds write lock on project before commit, assign-task runs concurrently -> assign-task hits WriteConflict, retries after commit, and rejects with INVALID_ASSIGNEE', async () => {
    const { projectId, taskId, pmId, memberId, now } = await seed();
    const pm = { userId: pmId, permissions: new Set<string>() };
    let assignWriteConflicts = 0;
    const removeBarrier = wrapProjectBarrier(projects, 'afterFirstSave');
    const assignBarrier = wrapProjectBarrier(projects, 'afterFirstFind', () => {
      assignWriteConflicts += 1;
      removeBarrier.release();
    });

    const removeHandler = new NestRemoveProjectMemberHandler(
      removeBarrier.repo,
      tasks,
      { now: () => now },
      uow,
    );
    const assignHandler = new NestAssignTaskHandler(
      assignBarrier.repo,
      tasks,
      { now: () => now },
      uow,
      eventBus,
    );

    const pendingRemove = removeHandler.execute(
      new RemoveProjectMemberCommand(pm, projectId, memberId),
    );
    await removeBarrier.reached;

    const pendingAssign = assignHandler
      .execute(new AssignTaskCommand(pm, taskId, memberId))
      .finally(() => {
        removeBarrier.release();
      });
    await assignBarrier.reached;
    assignBarrier.release();

    await expect(pendingRemove).resolves.toEqual({ reassignedTaskCount: 0 });
    await expect(pendingAssign).rejects.toMatchObject({
      code: 'INVALID_ASSIGNEE',
    });

    expect(assignWriteConflicts).toBeGreaterThanOrEqual(1);
    expect(assignBarrier.findCount()).toBeGreaterThanOrEqual(2);
    const finalProject = await projects.find(projectId);
    expect(finalProject?.members.some((m) => m.userId === memberId)).toBe(
      false,
    );
    expect(await tasks.find(taskId)).toMatchObject({
      assigneeId: null,
      version: 1,
    });
    expect(
      await connection
        .collection(OUTBOX_COLLECTION)
        .countDocuments({ routingKey: 'task.assigned' }),
    ).toBe(0);
  }, 30_000);

  it('CreateTask vs RemoveProjectMember (Order 1): create-task pauses after reading member, remove-member commits -> create-task retries and rejects with INVALID_ASSIGNEE', async () => {
    const { projectId, taskId, pmId, memberId, now } = await seed();
    const pm = { userId: pmId, permissions: new Set<string>() };
    const barrier = wrapProjectBarrier(projects, 'afterFirstFind');

    const createHandler = new NestCreateTaskHandler(
      barrier.repo,
      tasks as TaskRepository,
      { now: () => now },
      { next: () => randomUUID() },
      uow,
      eventBus,
    );
    const removeHandler = new NestRemoveProjectMemberHandler(
      projects,
      tasks,
      { now: () => now },
      uow,
    );

    const pendingCreate = createHandler.execute(
      new CreateTaskCommand(pm, projectId, {
        typeId: TASK_TYPE_ID,
        title: 'Should not assign removed member',
        assigneeId: memberId,
      }),
    );
    await barrier.reached;

    await expect(
      removeHandler.execute(
        new RemoveProjectMemberCommand(pm, projectId, memberId),
      ),
    ).resolves.toEqual({ reassignedTaskCount: 0 });

    barrier.release();
    await expect(pendingCreate).rejects.toMatchObject({
      code: 'INVALID_ASSIGNEE',
    });

    expect(barrier.findCount()).toBeGreaterThanOrEqual(2);
    expect(await connection.collection('tasks').countDocuments({})).toBe(1);
    expect(await tasks.find(taskId)).not.toBeNull();
    expect(
      await connection
        .collection(OUTBOX_COLLECTION)
        .countDocuments({ routingKey: 'task.assigned' }),
    ).toBe(0);
  }, 30_000);
});
