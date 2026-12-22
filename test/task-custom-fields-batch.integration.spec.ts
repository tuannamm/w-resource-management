import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { createResourceTestIndexes } from './index-specs';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import {
  ClientProxyFactory,
  Transport,
  type ClientProxy,
  type MicroserviceOptions,
} from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { firstValueFrom } from 'rxjs';
import { createConnection, type Connection } from 'mongoose';
import { buildGatewayData } from '@lib-infrastructure/gateway-rpc';
import {
  PROJECT_REPOSITORY,
  PROJECT_TYPE_REPOSITORY,
  TASK_REPOSITORY,
  TASK_TYPE_REPOSITORY,
} from '../src/bootstrap/tokens';
import { Project } from '../src/domain/project/project';
import { Task } from '../src/domain/task/task';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import { NestGetTaskCustomFieldsBatchHandler } from '../src/presentation/cqrs/resource.handlers';
import { ResourceGatewayRpcModule } from '../src/presentation/tcp/gateway-rpc.module';
import { TaskController } from '../src/presentation/tcp/task.controller';

function collectPlanInfo(
  node: unknown,
  out: { stages: Set<string>; indexNames: string[] },
): void {
  if (!node || typeof node !== 'object') return;
  const record = node as Record<string, unknown>;
  if (typeof record.stage === 'string') {
    out.stages.add(record.stage);
    if (typeof record.indexName === 'string') {
      out.indexNames.push(record.indexName);
    }
  }
  collectPlanInfo(record.queryPlan, out);
  collectPlanInfo(record.winningPlan, out);
  collectPlanInfo(record.inputStage, out);
  if (Array.isArray(record.inputStages)) {
    for (const child of record.inputStages) collectPlanInfo(child, out);
  }
  if (Array.isArray(record.shards)) {
    for (const shard of record.shards) collectPlanInfo(shard, out);
  }
}

describe('resource.tasks.customFields.batch integration (real Mongo + TCP)', () => {
  const now = '2026-12-14T00:00:00.000Z';
  const suffix = randomUUID().slice(0, 8);
  const savedLogAccess = process.env.LOG_ACCESS;

  let connection: Connection;
  let projects: MongoProjectRepository;
  let tasks: MongoTaskRepository;
  let app: INestApplication;
  let client: ClientProxy;
  const typeFindSpy = jest.fn(async () => null);
  const typeFindSchemaSpy = jest.fn(async () => null);

  beforeAll(async () => {
    process.env.LOG_ACCESS = 'false';
    connection = await createConnection(requireTestEnv('W1_MONGO_URI'), {
      dbName: `dx_cf_batch_${suffix}`,
      autoIndex: false,
    }).asPromise();
    await createResourceTestIndexes(connection);
    projects = new MongoProjectRepository(connection);
    tasks = new MongoTaskRepository(connection);

    const stubTypeRepo = {
      find: typeFindSpy,
      findSchema: typeFindSchemaSpy,
    };

    const moduleRef = await Test.createTestingModule({
      imports: [CqrsModule.forRoot(), ResourceGatewayRpcModule],
      controllers: [TaskController],
      providers: [
        NestGetTaskCustomFieldsBatchHandler,
        { provide: PROJECT_REPOSITORY, useValue: projects },
        { provide: TASK_REPOSITORY, useValue: tasks },
        { provide: PROJECT_TYPE_REPOSITORY, useValue: stubTypeRepo },
        { provide: TASK_TYPE_REPOSITORY, useValue: stubTypeRepo },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    const tcp = app.connectMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });
    await app.init();
    await app.startAllMicroservices();
    const port = (
      tcp.unwrap() as { address: () => { port: number } }
    ).address().port;

    client = ClientProxyFactory.create({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port },
    });
    await client.connect();
  }, 60_000);

  afterAll(async () => {
    try {
      await client?.close();
      await app?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close().catch(() => undefined);
    } finally {
      if (savedLogAccess === undefined) delete process.env.LOG_ACCESS;
      else process.env.LOG_ACCESS = savedLogAccess;
    }
  }, 30_000);

  beforeEach(async () => {
    typeFindSpy.mockClear();
    typeFindSchemaSpy.mockClear();
    await Promise.all(
      Object.values(connection.collections).map((collection) =>
        collection.deleteMany({}),
      ),
    );
  });

  it('returns only non-deleted tasks in visible projects, rejects invalid payloads, and uses _id_ without COLLSCAN', async () => {
    const visibleProject = Project.reconstitute({
      id: 'dx-proj-visible',
      key: 'DXVIS',
      name: 'dx-visible-project',
      status: 'active',
      managerId: 'dx-manager',
      managerAssignedBy: 'dx-manager',
      managerAssignedAt: now,
      members: [{ userId: 'dx-member', addedBy: 'dx-manager', addedAt: now }],
      createdBy: 'dx-manager',
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    });
    const hiddenProject = Project.reconstitute({
      id: 'dx-proj-hidden',
      key: 'DXHID',
      name: 'dx-hidden-project',
      status: 'active',
      managerId: 'dx-other-manager',
      managerAssignedBy: 'dx-other-manager',
      managerAssignedAt: now,
      members: [],
      createdBy: 'dx-other-manager',
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    });
    const deletedProject = Project.reconstitute({
      id: 'dx-proj-deleted',
      key: 'DXDEL',
      name: 'dx-deleted-project',
      status: 'active',
      managerId: 'dx-manager',
      managerAssignedBy: 'dx-manager',
      managerAssignedAt: now,
      members: [{ userId: 'dx-member', addedBy: 'dx-manager', addedAt: now }],
      createdBy: 'dx-manager',
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: now,
    });

    await projects.create(visibleProject);
    await projects.create(hiddenProject);
    await projects.create(deletedProject);

    await tasks.create(
      Task.reconstitute({
        id: 'dx-task-visible-cf',
        projectId: visibleProject.id,
        typeId: 'dx-type-1',
        schemaVersion: 2,
        customFields: { sev: 'high', tags: ['dx-a', 'dx-b'], count: 4 },
        number: 1,
        title: 'dx-visible-cf',
        status: 'todo',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'dx-manager',
        labels: [],
        createdBy: 'dx-manager',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }),
    );
    await tasks.create(
      Task.reconstitute({
        id: 'dx-task-visible-legacy',
        projectId: visibleProject.id,
        number: 2,
        title: 'dx-visible-legacy',
        status: 'todo',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'dx-manager',
        labels: [],
        createdBy: 'dx-manager',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }),
    );
    await tasks.create(
      Task.reconstitute({
        id: 'dx-task-hidden',
        projectId: hiddenProject.id,
        typeId: 'dx-type-1',
        schemaVersion: 2,
        customFields: { secret: 'dx-secret' },
        number: 1,
        title: 'dx-hidden',
        status: 'todo',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'dx-other-manager',
        labels: [],
        createdBy: 'dx-other-manager',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }),
    );
    await tasks.create(
      Task.reconstitute({
        id: 'dx-task-deleted',
        projectId: visibleProject.id,
        typeId: 'dx-type-1',
        schemaVersion: 2,
        customFields: { gone: true },
        number: 3,
        title: 'dx-deleted',
        status: 'todo',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'dx-manager',
        labels: [],
        createdBy: 'dx-manager',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: now,
      }),
    );
    await tasks.create(
      Task.reconstitute({
        id: 'dx-task-in-deleted-proj',
        projectId: deletedProject.id,
        typeId: 'dx-type-1',
        schemaVersion: 2,
        customFields: { orphan: true },
        number: 1,
        title: 'dx-orphan',
        status: 'todo',
        priority: 'medium',
        assigneeId: null,
        reporterId: 'dx-manager',
        labels: [],
        createdBy: 'dx-manager',
        createdAt: now,
        updatedAt: now,
        version: 1,
        deletedAt: null,
      }),
    );

    const requestedIds = [
      'dx-task-visible-cf',
      'dx-task-visible-legacy',
      'dx-task-hidden',
      'dx-task-deleted',
      'dx-task-in-deleted-proj',
      'dx-task-unknown',
    ];

    const memberResponse = await firstValueFrom(
      client.send(
        'resource.tasks.customFields.batch',
        buildGatewayData({
          user: { sub: 'dx-member', iss: 'https://issuer.example', permissions: [] },
          requestId: 'dx-req-1',
          body: { taskIds: requestedIds },
        }),
      ),
    );
    expect(
      memberResponse.items.sort((a: { taskId: string }, b: { taskId: string }) =>
        a.taskId.localeCompare(b.taskId),
      ),
    ).toEqual([
      {
        taskId: 'dx-task-visible-cf',
        typeId: 'dx-type-1',
        schemaVersion: 2,
        customFields: { sev: 'high', tags: ['dx-a', 'dx-b'], count: 4 },
      },
      {
        taskId: 'dx-task-visible-legacy',
        typeId: null,
        schemaVersion: null,
        customFields: {},
      },
    ]);
    // TypeEmbedInterceptor must pass { items } through without looking up types.
    expect(typeFindSpy).not.toHaveBeenCalled();
    expect(typeFindSchemaSpy).not.toHaveBeenCalled();

    const auditorResponse = await firstValueFrom(
      client.send(
        'resource.tasks.customFields.batch',
        buildGatewayData({
          user: {
            sub: 'dx-auditor',
            iss: 'https://issuer.example',
            permissions: ['projects:read-all'],
          },
          requestId: 'dx-req-2',
          body: { taskIds: requestedIds },
        }),
      ),
    );
    expect(
      auditorResponse.items
        .map((item: { taskId: string }) => item.taskId)
        .sort(),
    ).toEqual([
      'dx-task-hidden',
      'dx-task-visible-cf',
      'dx-task-visible-legacy',
    ]);

    for (const invalidBody of [
      { taskIds: [] },
      { taskIds: ['dx-task-1', 'dx-task-1'] },
      {
        taskIds: Array.from({ length: 101 }, (_, i) => `dx-extra-${i}`),
      },
      { taskIds: ['   '] },
    ]) {
      await expect(
        firstValueFrom(
          client.send(
            'resource.tasks.customFields.batch',
            buildGatewayData({
              user: { sub: 'dx-member', iss: 'https://issuer.example', permissions: [] },
              requestId: 'dx-req-invalid',
              body: invalidBody,
            }),
          ),
        ),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        details: { fields: ['taskIds'] },
      });
    }

    const taskExplain = (await tasks
      .getModel()
      .find({ _id: { $in: requestedIds }, deletedAt: null })
      .lean()
      .explain('executionStats')) as {
      queryPlanner?: { winningPlan?: unknown };
    };
    const taskPlan = { stages: new Set<string>(), indexNames: [] as string[] };
    collectPlanInfo(taskExplain.queryPlanner?.winningPlan, taskPlan);
    expect(taskPlan.stages.size).toBeGreaterThan(0);
    expect(taskPlan.stages.has('COLLSCAN')).toBe(false);
    expect(taskPlan.indexNames).toContain('_id_');

    const projectExplain = (await projects
      .getModel()
      .find({
        _id: { $in: [visibleProject.id, hiddenProject.id, deletedProject.id] },
        deletedAt: null,
      })
      .lean()
      .explain('executionStats')) as {
      queryPlanner?: { winningPlan?: unknown };
    };
    const projectPlan = {
      stages: new Set<string>(),
      indexNames: [] as string[],
    };
    collectPlanInfo(projectExplain.queryPlanner?.winningPlan, projectPlan);
    expect(projectPlan.stages.size).toBeGreaterThan(0);
    expect(projectPlan.stages.has('COLLSCAN')).toBe(false);
    expect(projectPlan.indexNames).toContain('_id_');
  });
});
