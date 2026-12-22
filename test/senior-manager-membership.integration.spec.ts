import { requireTestEnv } from '@lib-infrastructure/jest-preset/test-infra';
import { PROJECT_TYPE_ID, seedTypes } from './helpers/types';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { Controller, Module, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CommandBus } from '@nestjs/cqrs';
import {
  MessagePattern,
  Payload,
  Transport,
  type MicroserviceOptions,
} from '@nestjs/microservices';
import { getDatabaseConnectionToken } from '@lib-infrastructure/database';
import type { Connection } from 'mongoose';
import { AppModule } from '../src/app.module';
import { AddProjectMemberCommand } from '../src/application/commands/member.commands';
import {
  CreateProjectCommand,
  SetProjectManagerCommand,
} from '../src/application/commands/project.commands';
import { SENIOR_MANAGER_PERMISSION } from '../src/application/ports/authorization.ports';

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('SM cannot join projects integration (real w-resource-management + stub authorization RPC)', () => {
  const savedEnv = { ...process.env };
  const suffix = randomUUID().slice(0, 8);
  const seniorId = randomUUID();
  const senior2Id = randomUUID();
  const pmId = randomUUID();
  const pm2Id = randomUUID();
  const memberId = randomUUID();
  const seniorUsers = new Set([seniorId, senior2Id]);
  const calls: Array<{
    userId: string;
    permission: string;
    callerSub?: string;
  }> = [];

  let authzMode: 'normal' | 'fail' = 'normal';
  let authzApp: INestApplication | undefined;
  let resourceApp: INestApplication | undefined;
  let registryServer: HttpServer | undefined;
  let connection: Connection;
  let commandBus: CommandBus;

  beforeAll(async () => {
    const mongoUri = new URL(requireTestEnv('W1_MONGO_URI'));
    mongoUri.pathname = `/sm_join_guard_${suffix}`;
    const rabbitUri =
      requireTestEnv('RESOURCE_INTEGRATION_RABBITMQ_URI');

    @Controller()
    class StubAuthorizationController {
      @MessagePattern('authorization.users.hasPermission')
      hasPermission(
        @Payload()
        payload: {
          userId: string;
          permission: string;
          user?: { sub?: string };
        },
      ) {
        calls.push({
          userId: payload.userId,
          permission: payload.permission,
          callerSub: payload.user?.sub,
        });
        if (authzMode === 'fail') {
          throw new Error('simulated authorization failure');
        }
        return {
          allowed:
            payload.permission === SENIOR_MANAGER_PERMISSION &&
            seniorUsers.has(payload.userId),
        };
      }
    }

    @Module({ controllers: [StubAuthorizationController] })
    class StubAuthorizationModule {}

    authzApp = await NestFactory.create(StubAuthorizationModule, {
      logger: false,
      abortOnError: false,
    });
    const authzTcp = authzApp.connectMicroservice<MicroserviceOptions>({
      transport: Transport.TCP,
      options: { host: '127.0.0.1', port: 0 },
    });
    await authzApp.init();
    await authzApp.startAllMicroservices();
    const authzPort = (
      authzTcp.unwrap() as { address: () => { port: number } }
    ).address().port;

    const registryPort = await freePort();
    registryServer = createHttpServer((req, res) => {
      if (req.method === 'PUT' && req.url?.startsWith('/v1/instances/')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ heartbeatIntervalMs: 30_000 }));
        return;
      }
      if (req.method === 'DELETE' && req.url?.startsWith('/v1/instances/')) {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === 'GET' && req.url === '/v1/snapshot') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            instances: [
              {
                id: 'authz-stub-1',
                service: 'w-authorization',
                host: '127.0.0.1',
                port: authzPort,
                patterns: ['authorization.users.hasPermission'],
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      registryServer!.listen(registryPort, '127.0.0.1', resolve),
    );

    const envConfig = {
      SERVICE_NAME: 'w-resource-management',
      PORT: String(await freePort()),
      HEALTH_PORT: String(await freePort()),
      RESOURCE_HOST: '127.0.0.1',
      SERVICE_ADVERTISE_HOST: '127.0.0.1',
      REGISTRY_URL: `http://127.0.0.1:${registryPort}`,
      MONGODB_URI: mongoUri.toString(),
      RABBITMQ_URI: rabbitUri,
      RABBITMQ_QUEUE: `sm-guard-${suffix}`,
      RABBITMQ_EXCHANGE: `pm.events.sm.${suffix}`,
      RABBITMQ_DLX: `sm-guard-${suffix}.dlx`,
      RABBITMQ_DLQ: `sm-guard-${suffix}.dlq`,
      RABBITMQ_RETRY_DELAYS_MS: 'none',
    };
    Object.assign(process.env, envConfig);

    resourceApp = await NestFactory.create(
      AppModule.forRoot({
        env: envConfig,
        relay: { intervalMs: 60_000 },
      }),
      { logger: false, abortOnError: false },
    );
    await resourceApp.init();

    connection = resourceApp.get(getDatabaseConnectionToken());

    await seedTypes(connection);
    commandBus = resourceApp.get(CommandBus);
  }, 60_000);

  afterAll(async () => {
    try {
      await connection?.dropDatabase().catch(() => undefined);
      await resourceApp?.close().catch(() => undefined);
      await authzApp?.close().catch(() => undefined);
      if (registryServer) {
        await new Promise<void>((resolve) =>
          registryServer!.close(() => resolve()),
        );
      }
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in savedEnv)) delete process.env[key];
      }
      Object.assign(process.env, savedEnv);
    }
  }, 30_000);

  beforeEach(async () => {
    authzMode = 'normal';
    calls.length = 0;
    for (const col of ['projects', 'project_list_view']) {
      await connection.db!.collection(col).deleteMany({});
    }
  });

  it('allows SM acting user with non-SM targets, rejects SM targets with SENIOR_MANAGER_NOT_ALLOWED, and fails closed with 503 on RPC failure', async () => {
    const smActor = {
      userId: seniorId,
      permissions: new Set([
        'projects:create',
        'projects:manage-all',
        SENIOR_MANAGER_PERMISSION,
      ]),
    };

    // 1. Create with SM managerId -> rejected, zero DB write
    await expect(
      commandBus.execute(
        new CreateProjectCommand(smActor, {
          typeId: PROJECT_TYPE_ID,
          key: 'SMCRE',
          name: 'Blocked Create',
          managerId: senior2Id,
        }),
      ),
    ).rejects.toMatchObject({ code: 'SENIOR_MANAGER_NOT_ALLOWED' });
    expect(await connection.db!.collection('projects').countDocuments()).toBe(
      0,
    );
    expect(calls[calls.length - 1]).toEqual({
      userId: senior2Id,
      permission: 'approvals:decide',
      callerSub: 'system:w-resource-management',
    });

    // 2. SM acts to create project with non-SM manager, add non-SM member, change PM -> succeeds
    const created = await commandBus.execute(
      new CreateProjectCommand(smActor, {
        typeId: PROJECT_TYPE_ID,
        key: 'SMJOIN',
        name: 'Allowed Project',
        managerId: pmId,
      }),
    );
    expect(created.managerId).toBe(pmId);

    const added = await commandBus.execute(
      new AddProjectMemberCommand(smActor, created.id, memberId),
    );
    expect(added.userId).toBe(memberId);

    const changed = await commandBus.execute(
      new SetProjectManagerCommand(smActor, created.id, pm2Id),
    );
    expect(changed.managerId).toBe(pm2Id);

    // 3. Adding SM as member or setting SM as PM -> rejected with SENIOR_MANAGER_NOT_ALLOWED, zero DB change
    const beforeReject = await connection
      .db!.collection('projects')
      .findOne({ _id: created.id as never });
    await expect(
      commandBus.execute(
        new AddProjectMemberCommand(smActor, created.id, seniorId),
      ),
    ).rejects.toMatchObject({ code: 'SENIOR_MANAGER_NOT_ALLOWED' });
    await expect(
      commandBus.execute(
        new SetProjectManagerCommand(smActor, created.id, senior2Id),
      ),
    ).rejects.toMatchObject({ code: 'SENIOR_MANAGER_NOT_ALLOWED' });
    const afterReject = await connection
      .db!.collection('projects')
      .findOne({ _id: created.id as never });
    expect(afterReject?.version).toBe(beforeReject?.version);

    // 4. RPC failure -> 503 DEPENDENCY_UNAVAILABLE and zero DB write
    authzMode = 'fail';
    const otherPm = randomUUID();
    const otherMember = randomUUID();
    await expect(
      commandBus.execute(
        new CreateProjectCommand(smActor, {
          typeId: PROJECT_TYPE_ID,
          key: 'SMERR',
          name: 'Authz Outage',
          managerId: otherPm,
        }),
      ),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    await expect(
      commandBus.execute(
        new AddProjectMemberCommand(smActor, created.id, otherMember),
      ),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    await expect(
      commandBus.execute(
        new SetProjectManagerCommand(smActor, created.id, otherPm),
      ),
    ).rejects.toMatchObject({ code: 'DEPENDENCY_UNAVAILABLE' });
    expect(await connection.db!.collection('projects').countDocuments()).toBe(
      1,
    );
    expect(
      (
        await connection
          .db!.collection('projects')
          .findOne({ _id: created.id as never })
      )?.version,
    ).toBe(beforeReject?.version);
  });
});
