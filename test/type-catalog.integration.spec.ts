import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import {
  getDatabaseConnectionToken,
  UnitOfWork,
} from '@lib-infrastructure/database';
import { OUTBOX_COLLECTION } from '@lib-infrastructure/events';
import { startRabbitMQ } from '@lib-infrastructure/rabbitmq';
import type { Connection } from 'mongoose';
import { AppModule } from '../src/app.module';
import { CreateProjectCommand } from '../src/application/commands/project.commands';
import {
  CreateTaskCommand,
  UpdateTaskCommand,
} from '../src/application/commands/task.commands';
import { allowNonSeniorManagerChecker } from '../src/application/ports/authorization.ports';
import type { TypeRepository } from '../src/application/ports/type.ports';
import { ListProjectsQuery } from '../src/application/queries/project.queries';
import {
  ListMyTasksQuery,
  ListTasksQuery,
} from '../src/application/queries/task.queries';
import { useType } from '../src/application/resource-support';
import type { TypeCatalogHandler } from '../src/application/types/type-catalog.handler';
import {
  PROJECT_TYPE_CATALOG,
  TASK_TYPE_CATALOG,
  TASK_TYPE_REPOSITORY,
} from '../src/bootstrap/tokens';

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function until<T>(fn: () => Promise<T | false>): Promise<T> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for condition');
}

describe('type catalogs (real Mongo rs0 + RabbitMQ)', () => {
  const savedEnv = { ...process.env };
  const suffix = randomUUID().slice(0, 8);
  const admin = {
    userId: randomUUID(),
    permissions: new Set(['types:manage', 'projects:manage-all']),
  };
  let registry: Server;
  let app: INestApplication;
  let connection: Connection;
  let commands: CommandBus;
  let queries: QueryBus;
  let projectTypes: TypeCatalogHandler;
  let taskTypes: TypeCatalogHandler;
  let uow: UnitOfWork;

  beforeAll(async () => {
    const mongoUri = new URL(process.env.W1_MONGO_URI!);
    mongoUri.pathname = `/types_${suffix}`;
    registry = createHttpServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ heartbeatIntervalMs: 30_000, instances: [] }),
      );
    });
    await new Promise<void>((resolve) =>
      registry.listen(0, '127.0.0.1', resolve),
    );
    Object.assign(process.env, {
      SERVICE_NAME: 'w-resource-management',
      PORT: String(await freePort()),
      HEALTH_PORT: String(await freePort()),
      HEALTH_HOST: '127.0.0.1',
      RESOURCE_HOST: '127.0.0.1',
      SERVICE_ADVERTISE_HOST: '127.0.0.1',
      REGISTRY_URL: `http://127.0.0.1:${(registry.address() as AddressInfo).port}`,
      MONGODB_URI: mongoUri.toString(),
      RABBITMQ_URI: process.env.RESOURCE_INTEGRATION_RABBITMQ_URI,
      RABBITMQ_QUEUE: `types.${suffix}`,
      RABBITMQ_EXCHANGE: `pm.events.types.${suffix}`,
      RABBITMQ_DLX: `types.${suffix}.dlx`,
      RABBITMQ_DLQ: `types.${suffix}.dlq`,
      RABBITMQ_RETRY_DELAYS_MS: 'none',
    });
    app = await NestFactory.create(
      AppModule.forRoot({
        relay: { intervalMs: 100 },
        authorizationChecker: allowNonSeniorManagerChecker,
      }),
      { logger: false, abortOnError: false },
    );
    await app.init();
    await startRabbitMQ(app);
    await app.startAllMicroservices();
    connection = app.get(getDatabaseConnectionToken());
    commands = app.get(CommandBus);
    queries = app.get(QueryBus);
    uow = app.get(UnitOfWork);
    projectTypes = app.get(PROJECT_TYPE_CATALOG);
    taskTypes = app.get(TASK_TYPE_CATALOG);
  }, 60_000);

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await app?.close();
    await new Promise<void>((resolve) => registry.close(() => resolve()));
    for (const key of Object.keys(process.env))
      if (!(key in savedEnv)) delete process.env[key];
    Object.assign(process.env, savedEnv);
  }, 30_000);

  const make = (catalog: TypeCatalogHandler, code: string) =>
    catalog.create(admin, { code, name: code, color: 'ok', icon: 'info' });
  const project = (key: string, typeId: string) =>
    commands.execute(
      new CreateProjectCommand(admin, {
        key,
        name: key,
        managerId: randomUUID(),
        typeId,
      }),
    );
  const task = (projectId: string, typeId: string) =>
    commands.execute(
      new CreateTaskCommand(admin, projectId, { title: 'T', typeId }),
    );

  it('keeps codes unique per kind and publishes catalog events', async () => {
    await make(projectTypes, 'SHARED');
    await make(taskTypes, 'SHARED');
    await expect(make(taskTypes, 'SHARED')).rejects.toMatchObject({
      code: 'TYPE_CODE_TAKEN',
    });
    const events = await connection
      .db!.collection(OUTBOX_COLLECTION)
      .find({ routingKey: /_type\.created$/ })
      .toArray();
    expect(events.map((event) => event.routingKey).sort()).toEqual([
      'project_type.created',
      'task_type.created',
    ]);
  });

  it('filters the lists by type and refreshes rows after a rename', async () => {
    const internal = await make(projectTypes, 'INTERNAL');
    const client = await make(projectTypes, 'CLIENT');
    const bug = await make(taskTypes, 'BUG');
    const chore = await make(taskTypes, 'CHORE');
    const first = await project('AA', internal.id);
    await project('BB', client.id);
    const bugTask = await task(first.id, bug.id);
    await task(first.id, chore.id);

    const projects = await queries.execute(
      new ListProjectsQuery(admin, { typeId: internal.id }),
    );
    expect(projects.items.map((row: any) => row.key)).toEqual(['AA']);
    const tasks = await queries.execute(
      new ListTasksQuery(admin, first.id, { typeId: bug.id }),
    );
    expect(tasks.items).toEqual([
      expect.objectContaining({
        id: bugTask.id,
        type: expect.objectContaining({ code: 'BUG', name: 'BUG' }),
      }),
    ]);
    await expect(
      queries.execute(new ListMyTasksQuery(admin, { typeId: bug.id })),
    ).resolves.toMatchObject({ items: [] });

    await taskTypes.update(admin, bug.id, {
      name: 'Defect',
      color: 'err',
      version: 1,
    });
    await taskTypes.setActive(admin, bug.id, false, 2);
    await until(async () => {
      const row = await connection
        .db!.collection<{ _id: string; type: any }>('task_list_view')
        .findOne({ _id: bugTask.id });
      return (
        row?.type.name === 'Defect' &&
        row.type.color === 'err' &&
        row.type.active === false
      );
    });

    // The inactive type stays on old data but cannot be chosen again.
    await expect(task(first.id, bug.id)).rejects.toMatchObject({
      code: 'TYPE_INACTIVE',
    });
    await expect(task(first.id, randomUUID())).rejects.toMatchObject({
      code: 'TYPE_NOT_FOUND',
    });
    await expect(
      commands.execute(
        new UpdateTaskCommand(admin, bugTask.id, {
          title: 'Renamed',
          typeId: bug.id,
        }),
      ),
    ).resolves.toMatchObject({ title: 'Renamed' });
    await commands.execute(
      new UpdateTaskCommand(admin, bugTask.id, { typeId: chore.id }),
    );
    const changed = await connection
      .db!.collection(OUTBOX_COLLECTION)
      .find({ routingKey: 'task.type_changed' })
      .toArray();
    expect(changed).toHaveLength(1);
    await expect(
      commands.execute(
        new UpdateTaskCommand(admin, bugTask.id, { typeId: bug.id }),
      ),
    ).rejects.toMatchObject({ code: 'TYPE_INACTIVE' });
  }, 30_000);

  it('never leaves a new reference to a type deactivated mid-transaction', async () => {
    const type = await make(taskTypes, 'RACE');
    const types = app.get<TypeRepository>(TASK_TYPE_REPOSITORY);
    let reached!: () => void;
    let resume!: () => void;
    const atLock = new Promise<void>((resolve) => (reached = resolve));
    const gate = new Promise<void>((resolve) => (resume = resolve));
    let attempts = 0;
    const referencing = uow.run(async () => {
      // Pin the snapshot before the deactivation commits.
      await types.find(type.id);
      if (++attempts === 1) {
        reached();
        await gate;
      }
      await useType(types, type.id);
    });
    await atLock;
    await taskTypes.setActive(admin, type.id, false, 1);
    resume();
    await expect(referencing).rejects.toMatchObject({ code: 'TYPE_INACTIVE' });
    expect(attempts).toBe(2);
  }, 30_000);
});
