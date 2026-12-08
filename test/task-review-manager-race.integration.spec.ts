import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { CqrsModule, EventBus } from '@nestjs/cqrs';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
} from '@lib-infrastructure/database';
import { EventPublishModule, OUTBOX_COLLECTION } from '@lib-infrastructure/events';
import type { Connection } from 'mongoose';
import { SetProjectManagerCommand } from '../src/application/commands/project.commands';
import { ChangeTaskStatusCommand } from '../src/application/commands/task.commands';
import { SetProjectManagerHandler } from '../src/application/commands/project-command.handlers';
import { ChangeTaskStatusHandler } from '../src/application/commands/task-command.handlers';
import type { ProjectRepository } from '../src/application/ports/resource.ports';
import type { Project } from '../src/domain/project/project';
import type { Task } from '../src/domain/task/task';
import {
  ProjectManagerChangedEvent,
  RESOURCE_INTEGRATION_EVENTS,
  TaskReviewRequestedEvent,
} from '../src/infrastructure/events';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';

/**
 * Mirrors w-manage-approval's effective-approver precedence (AP-D9 / resolveEffectiveApprovers):
 * a scope reassign wins over a request's approvers only if reassign occurredAt > request occurredAt.
 */
function effectiveApprovers(
  request: { approvers: string[]; occurredAt: string },
  reassign: { approvers: string[]; occurredAt: string },
  deliveryOrder: 'reassign-first' | 'request-first',
): string[] {
  const reqTime = new Date(request.occurredAt).getTime();
  const reassignTime = new Date(reassign.occurredAt).getTime();
  if (deliveryOrder === 'reassign-first') {
    return reassignTime > reqTime
      ? [...reassign.approvers]
      : [...request.approvers];
  }
  return reassignTime > reqTime
    ? [...reassign.approvers]
    : [...request.approvers];
}

describe('F1 regression: concurrent task review request vs setManager race (real Mongo rs)', () => {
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
    const uri = new URL(process.env.W1_MONGO_URI!);
    uri.pathname = `/f1_pm_race_${randomUUID().replaceAll('-', '')}`;
    Object.assign(process.env, {
      MONGODB_URI: uri.toString(),
      SERVICE_NAME: 'w-resource-management',
      RABBITMQ_URI:
        process.env.RESOURCE_INTEGRATION_RABBITMQ_URI ??
        'amqp://guest:guest@127.0.0.1:5672',
      RABBITMQ_QUEUE: `f1-pm-race-${randomUUID().slice(0, 8)}`,
    });

    testingModule = await Test.createTestingModule({
      imports: [
        CqrsModule.forRoot(),
        DatabaseModule,
        EventPublishModule.forRoot({ relay: { intervalMs: 60_000 } }),
        EventPublishModule.forFeature(RESOURCE_INTEGRATION_EVENTS),
      ],
    }).compile();
    await testingModule.init();

    connection = testingModule.get(getDatabaseConnectionToken());
    uow = testingModule.get(UnitOfWork);
    eventBus = testingModule.get(EventBus);
    projects = new MongoProjectRepository(connection, uow);
    tasks = new MongoTaskRepository(connection, uow);
    await projects.ensureIndexes();
    await tasks.ensureIndexes();
    await connection.db!.createCollection(OUTBOX_COLLECTION).catch(() => undefined);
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
    await connection.collection('tasks').deleteMany({});
    await connection.collection('projects').deleteMany({});
    const projectId = randomUUID();
    const taskId = randomUUID();
    const oldPm = randomUUID();
    const newPm = randomUUID();
    const member = randomUUID();
    const now = new Date().toISOString();
    await projects.create({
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
    } as Project);
    await tasks.create({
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
    } as Task);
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
      findByIdempotency: (actorId, key) => repo.findByIdempotency(actorId, key),
      list: (filter) => repo.list(filter),
      create: (project) => repo.create(project),
      save: (project, expectedVersion) => repo.save(project, expectedVersion),
      lockManager: (projectId, expectedManagerId) =>
        repo.lockManager(projectId, expectedManagerId),
    };
    return {
      repo: wrapped,
      reached,
      release: releaseBarrier,
      findCount: () => calls,
    };
  }

  it('Order 1 (review reads old PM first, setManager commits, review resumes): retries review tx and emits task.review_requested with new PM', async () => {
    const { projectId, taskId, oldPm, newPm, member } = await seed();
    const barrier = wrapFirstFindBarrier(projects);
    const clock = { now: () => new Date().toISOString() };

    const reviewHandler = new ChangeTaskStatusHandler(
      barrier.repo,
      tasks,
      clock,
      uow,
      {
        publish: (data) => eventBus.publish(new TaskReviewRequestedEvent(data)),
      },
    );
    const setManagerHandler = new SetProjectManagerHandler(
      projects,
      clock,
      uow,
      {
        publish: (data) =>
          eventBus.publish(new ProjectManagerChangedEvent(data)),
      },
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
    await new Promise((resolve) => setTimeout(resolve, 25));
    barrier.release();
    await pendingReview;

    expect(barrier.findCount()).toBeGreaterThanOrEqual(2);

    const rows = await connection
      .collection(OUTBOX_COLLECTION)
      .find({ source: 'w-resource-management' })
      .toArray();
    const requestRow = rows.find((r) => r.routingKey === 'task.review_requested');
    const reassignRow = rows.find(
      (r) => r.routingKey === 'project.manager_changed',
    );
    expect(requestRow).toBeTruthy();
    expect(reassignRow).toBeTruthy();

    expect(requestRow!.envelope.data.managerId).toBe(newPm);
    expect(requestRow!.envelope.approval.approvers).toEqual([newPm]);

    for (const order of ['reassign-first', 'request-first'] as const) {
      const approvers = effectiveApprovers(
        {
          approvers: requestRow!.envelope.approval.approvers,
          occurredAt: requestRow!.envelope.occurredAt,
        },
        {
          approvers: reassignRow!.envelope.approval.approvers,
          occurredAt: reassignRow!.envelope.occurredAt,
        },
        order,
      );
      expect(approvers).toEqual([newPm]);
      expect(approvers.includes(oldPm)).toBe(false);
      expect(approvers.includes(newPm)).toBe(true);
    }

    const currentProject = await projects.find(projectId);
    expect(currentProject?.managerId).toBe(newPm);
    expect(currentProject).not.toHaveProperty('managerLockSeq');
  }, 30_000);

  it('Order 2 (setManager reads old PM first, review commits first, setManager resumes): retries setManager with occurredAt strictly after review request', async () => {
    const { projectId, taskId, oldPm, newPm, member } = await seed();
    const barrier = wrapFirstFindBarrier(projects);
    const clock = { now: () => new Date().toISOString() };

    const reviewHandler = new ChangeTaskStatusHandler(
      projects,
      tasks,
      clock,
      uow,
      {
        publish: (data) => eventBus.publish(new TaskReviewRequestedEvent(data)),
      },
    );
    const setManagerHandler = new SetProjectManagerHandler(
      barrier.repo,
      clock,
      uow,
      {
        publish: (data) =>
          eventBus.publish(new ProjectManagerChangedEvent(data)),
      },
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
    await new Promise((resolve) => setTimeout(resolve, 25));
    barrier.release();
    await pendingSetManager;

    expect(barrier.findCount()).toBeGreaterThanOrEqual(2);

    const rows = await connection
      .collection(OUTBOX_COLLECTION)
      .find({ source: 'w-resource-management' })
      .toArray();
    const requestRow = rows.find((r) => r.routingKey === 'task.review_requested');
    const reassignRow = rows.find(
      (r) => r.routingKey === 'project.manager_changed',
    );
    expect(requestRow).toBeTruthy();
    expect(reassignRow).toBeTruthy();

    const reqTime = new Date(requestRow!.envelope.occurredAt).getTime();
    const reassignTime = new Date(reassignRow!.envelope.occurredAt).getTime();
    expect(reassignTime).toBeGreaterThan(reqTime);

    for (const order of ['reassign-first', 'request-first'] as const) {
      const approvers = effectiveApprovers(
        {
          approvers: requestRow!.envelope.approval.approvers,
          occurredAt: requestRow!.envelope.occurredAt,
        },
        {
          approvers: reassignRow!.envelope.approval.approvers,
          occurredAt: reassignRow!.envelope.occurredAt,
        },
        order,
      );
      expect(approvers).toEqual([newPm]);
      expect(approvers.includes(oldPm)).toBe(false);
      expect(approvers.includes(newPm)).toBe(true);
    }

    const currentProject = await projects.find(projectId);
    expect(currentProject?.managerId).toBe(newPm);
    expect(currentProject).not.toHaveProperty('managerLockSeq');
  }, 30_000);
});
