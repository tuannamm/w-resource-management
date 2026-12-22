import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { createResourceTestIndexes } from './index-specs';
import { Task } from '../src/domain/task/task';
import { Project } from '../src/domain/project/project';
import 'reflect-metadata';
import {
  CreateApprovalRequestCommand,
  UpdateParticipantsCommand,
} from '../src/infrastructure/commands';
import {
  NestChangeTaskStatusHandler,
  NestSetProjectManagerHandler,
} from '../src/presentation/cqrs/resource.handlers';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { CqrsModule, EventBus } from '@nestjs/cqrs';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
} from '@lib-infrastructure/database';
import {
  CommandBus,
  CommandPublishModule,
  EventPublishModule,
  OUTBOX_COLLECTION,
} from '@lib-infrastructure/events';
import type { Connection } from 'mongoose';
import { SetProjectManagerCommand } from '../src/application/commands/project.commands';
import { ChangeTaskStatusCommand } from '../src/application/commands/task.commands';
import type { ProjectRepository } from '../src/application/ports/resource.ports';
import { RESOURCE_INTEGRATION_EVENTS } from '../src/infrastructure/events';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';

describe('F1 regression: concurrent task review request vs setManager race (real Mongo rs)', () => {
  let testingModule: TestingModule;
  let connection: Connection;
  let uow: UnitOfWork;
  let projects: MongoProjectRepository;
  let tasks: MongoTaskRepository;
  let eventBus: EventBus;
  let commandBus: CommandBus;

  const originalEnv = {
    MONGODB_URI: process.env.MONGODB_URI,
    SERVICE_NAME: process.env.SERVICE_NAME,
    RABBITMQ_URI: process.env.RABBITMQ_URI,
    RABBITMQ_QUEUE: process.env.RABBITMQ_QUEUE,
  };

  beforeAll(async () => {
    const uri = new URL(requireTestEnv('W1_MONGO_URI'));
    uri.pathname = `/f1_pm_race_${randomUUID().replaceAll('-', '')}`;
    Object.assign(process.env, {
      MONGODB_URI: uri.toString(),
      SERVICE_NAME: 'w-resource-management',
      RABBITMQ_URI:
        requireTestEnv('RESOURCE_INTEGRATION_RABBITMQ_URI'),
      RABBITMQ_QUEUE: `f1-pm-race-${randomUUID().slice(0, 8)}`,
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
    commandBus = testingModule.get(CommandBus);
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

  afterEach(() => jest.restoreAllMocks());

  function setCommandTimestamps(mode: 'equal' | 'skewed') {
    let sent = 0;
    const send = commandBus.send.bind(commandBus);
    jest.spyOn(commandBus, 'send').mockImplementation((command) => {
      const occurredAt =
        sent++ === 0 || mode === 'equal'
          ? '2026-12-09T00:00:00.123Z'
          : '2026-12-08T00:00:00.123Z';
      Object.defineProperty(command, 'occurredAt', { value: occurredAt });
      send(command);
    });
  }

  async function seed() {
    await connection.collection(OUTBOX_COLLECTION).deleteMany({});
    await connection.collection('project_list_view').deleteMany({});
    await connection.collection('task_list_view').deleteMany({});
    await connection.collection('tasks').deleteMany({});
    await connection.collection('projects').deleteMany({});
    const projectId = randomUUID();
    const taskId = randomUUID();
    const oldPm = randomUUID();
    const newPm = randomUUID();
    const member = randomUUID();
    const now = new Date().toISOString();
    await projects.create(
      Project.reconstitute({
        id: projectId,
        key: 'RACE',
        name: 'Race Project',
        status: 'active',
        managerId: oldPm,
        managerAssignedBy: oldPm,
        managerAssignedAt: now,
        members: [{ userId: member, addedBy: oldPm, addedAt: now }],
        createdBy: oldPm,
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
        status: 'in_progress',
        priority: 'medium',
        assigneeId: member,
        reporterId: member,
        labels: [],
        createdBy: member,
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }) as Task,
    );
    return { projectId, taskId, oldPm, newPm, member };
  }

  function wrapFirstFindBarrier(repo: ProjectRepository): {
    repo: ProjectRepository;
    reached: Promise<void>;
    release: () => void;
    findCount: () => number;
  } {
    let signalReached!: () => void;
    let releaseBarrier!: () => void;
    const reached = new Promise<void>((resolve) => {
      signalReached = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    let calls = 0;
    const wrapped: ProjectRepository = {
      find: async (id) => {
        const result = await repo.find(id);
        calls += 1;
        if (calls === 1) {
          signalReached();
          await gate;
        }
        return result;
      },
      findMany: (ids) => repo.findMany(ids),
      findByIdempotency: (actorId, key) => repo.findByIdempotency(actorId, key),
      create: (project) => repo.create(project),
      save: (project, expectedVersion) => repo.save(project, expectedVersion),
      nextApprovalRevision: (id) => repo.nextApprovalRevision(id),
      lockManager: (projectId, expectedManagerId) =>
        repo.lockManager(projectId, expectedManagerId),
      lockActiveForTask: (projectId, expectation) =>
        repo.lockActiveForTask(projectId, expectation),
    };
    return {
      repo: wrapped,
      reached,
      release: releaseBarrier,
      findCount: () => calls,
    };
  }

  it('allocates unique revisions for concurrent reviews and prevents a stale project save from resetting the counter', async () => {
    const { projectId, taskId, oldPm, newPm, member } = await seed();
    const staleProject = (await projects.find(projectId))!;
    const otherTaskId = randomUUID();
    await tasks.create(
      Task.reconstitute({
        ...(await tasks.find(taskId))!,
        id: otherTaskId,
        number: 2,
      }),
    );
    const review = new NestChangeTaskStatusHandler(
      projects,
      tasks,
      { now: () => new Date().toISOString() },
      uow,
      eventBus,
      commandBus,
    );
    const actor = { userId: member, permissions: new Set<string>() };
    await Promise.all(
      [taskId, otherTaskId].map((id) =>
        review.execute(new ChangeTaskStatusCommand(actor, id, 'in_review')),
      ),
    );
    const rows = await connection
      .collection(OUTBOX_COLLECTION)
      .find({
        'envelope.pattern': 'approval.create_request',
      })
      .toArray();
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.envelope.version === 2)).toBe(true);
    expect(
      await projects.save(
        Project.reconstitute({
          ...staleProject,
          name: 'Stale edit',
          version: 2,
        }),
        1,
      ),
    ).toBe(false);
    const freshProject = (await projects.find(projectId))!;
    expect(freshProject.approvalRevision).toBe(2);
    expect(
      await projects.save(
        Project.reconstitute({
          ...freshProject.toSnapshot(),
          name: 'Fresh edit',
          version: 2,
        }),
        1,
      ),
    ).toBe(true);
    await new NestSetProjectManagerHandler(
      projects,
      { now: () => new Date().toISOString() },
      uow,
      eventBus,
      commandBus,
    ).execute(
      new SetProjectManagerCommand(
        { userId: oldPm, permissions: new Set(['projects:manage-all']) },
        projectId,
        newPm,
      ),
    );
    const reassign = await connection.collection(OUTBOX_COLLECTION).findOne({
      'envelope.pattern': 'approval.update_participants',
    });
    expect(reassign!.envelope.data.revision).toBe(3);
    expect((await projects.find(projectId))!.approvalRevision).toBe(3);
    const manager = new NestSetProjectManagerHandler(
      projects,
      { now: () => new Date().toISOString() },
      uow,
      eventBus,
      commandBus,
    );
    const admin = {
      userId: oldPm,
      permissions: new Set(['projects:manage-all']),
    };
    await manager.execute(
      new SetProjectManagerCommand(admin, projectId, oldPm),
    );
    await manager.execute(
      new SetProjectManagerCommand(admin, projectId, oldPm),
    );
    expect((await projects.find(projectId))!.approvalRevision).toBe(4);
    const reassignments = await connection
      .collection(OUTBOX_COLLECTION)
      .find({
        'envelope.pattern': 'approval.update_participants',
      })
      .toArray();
    expect(
      reassignments.map((row) => row.envelope.data.revision).sort(),
    ).toEqual([3, 4]);
  });

  it.each(['equal', 'skewed'] as const)(
    'Order 1: review retries after reassignment with %s timestamps and a newer revision',
    async (timestamps) => {
      setCommandTimestamps(timestamps);
      const { projectId, taskId, oldPm, newPm, member } = await seed();
      const barrier = wrapFirstFindBarrier(projects);
      const clock = { now: () => new Date().toISOString() };

      const reviewHandler = new NestChangeTaskStatusHandler(
        barrier.repo,
        tasks,
        clock,
        uow,
        eventBus,
        commandBus,
      );
      const setManagerHandler = new NestSetProjectManagerHandler(
        projects,
        clock,
        uow,
        eventBus,
        commandBus,
      );

      const pendingReview = reviewHandler.execute(
        new ChangeTaskStatusCommand(
          { userId: member, permissions: new Set() },
          taskId,
          'in_review',
        ),
      );
      await barrier.reached;

      await setManagerHandler.execute(
        new SetProjectManagerCommand(
          { userId: oldPm, permissions: new Set(['projects:manage-all']) },
          projectId,
          newPm,
        ),
      );
      barrier.release();
      await pendingReview;

      expect(barrier.findCount()).toBeGreaterThanOrEqual(2);

      const rows = await connection
        .collection(OUTBOX_COLLECTION)
        .find({ source: 'w-resource-management' })
        .toArray();
      const requestRow = rows.find(
        (r) => r.envelope.pattern === 'approval.create_request',
      );
      const reassignRow = rows.find(
        (r) => r.envelope.pattern === 'approval.update_participants',
      );
      expect(rows).toHaveLength(4);
      expect(rows.filter((row) => row.kind === 'event')).toHaveLength(2);
      expect(requestRow).toBeTruthy();
      expect(reassignRow).toBeTruthy();

      expect(requestRow!.envelope.data.participants.projectManager).toEqual([
        newPm,
      ]);

      expect(reassignRow!.envelope.data.revision).toBe(1);
      expect(requestRow!.envelope.data.participants.projectManager).toEqual([
        newPm,
      ]);
      expect(reassignRow!.envelope.data.userIds).toEqual([newPm]);
      const first = reassignRow!.envelope;
      const second = requestRow!.envelope;
      if (timestamps === 'equal')
        expect(second.occurredAt).toBe(first.occurredAt);
      else expect(second.occurredAt < first.occurredAt).toBe(true);

      const currentProject = await projects.find(projectId);
      expect(currentProject?.managerId).toBe(newPm);
      expect(currentProject?.approvalRevision).toBe(2);
      expect(currentProject).not.toHaveProperty('managerLockSeq');
    },
    30_000,
  );

  it.each(['equal', 'skewed'] as const)(
    'Order 2: manager change retries after review with %s timestamps and a newer revision',
    async (timestamps) => {
      setCommandTimestamps(timestamps);
      const { projectId, taskId, oldPm, newPm, member } = await seed();
      const barrier = wrapFirstFindBarrier(projects);
      const clock = { now: () => new Date().toISOString() };

      const reviewHandler = new NestChangeTaskStatusHandler(
        projects,
        tasks,
        clock,
        uow,
        eventBus,
        commandBus,
      );
      const setManagerHandler = new NestSetProjectManagerHandler(
        barrier.repo,
        clock,
        uow,
        eventBus,
        commandBus,
      );

      const pendingSetManager = setManagerHandler.execute(
        new SetProjectManagerCommand(
          { userId: oldPm, permissions: new Set(['projects:manage-all']) },
          projectId,
          newPm,
        ),
      );
      await barrier.reached;

      await reviewHandler.execute(
        new ChangeTaskStatusCommand(
          { userId: member, permissions: new Set() },
          taskId,
          'in_review',
        ),
      );
      barrier.release();
      await pendingSetManager;

      expect(barrier.findCount()).toBeGreaterThanOrEqual(2);

      const rows = await connection
        .collection(OUTBOX_COLLECTION)
        .find({ source: 'w-resource-management' })
        .toArray();
      const requestRow = rows.find(
        (r) => r.envelope.pattern === 'approval.create_request',
      );
      const reassignRow = rows.find(
        (r) => r.envelope.pattern === 'approval.update_participants',
      );
      expect(rows).toHaveLength(4);
      expect(rows.filter((row) => row.kind === 'event')).toHaveLength(2);
      expect(requestRow).toBeTruthy();
      expect(reassignRow).toBeTruthy();

      expect(reassignRow!.envelope.data.revision).toBe(2);
      expect(requestRow!.envelope.data.participants.projectManager).toEqual([
        oldPm,
      ]);
      expect(reassignRow!.envelope.data.userIds).toEqual([newPm]);
      const first = requestRow!.envelope;
      const second = reassignRow!.envelope;
      if (timestamps === 'equal')
        expect(second.occurredAt).toBe(first.occurredAt);
      else expect(second.occurredAt < first.occurredAt).toBe(true);

      const currentProject = await projects.find(projectId);
      expect(currentProject?.managerId).toBe(newPm);
      expect(currentProject?.approvalRevision).toBe(2);
      expect(currentProject).not.toHaveProperty('managerLockSeq');
    },
    30_000,
  );
});
