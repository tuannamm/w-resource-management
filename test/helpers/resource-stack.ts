import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';

const appDir = path.resolve(__dirname, '../..');
const sibling = (name) => path.resolve(appDir, '..', name);
const gatewayRequire = createRequire(
  path.join(sibling('api-gateway'), 'package.json'),
);
const { createConnection } = require('mongoose');
const amqp = require('amqplib');
const password = 'Resource-Test-Only!42';

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
async function until(check, description, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch {
      /* Dependencies may still be starting. */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting for ${description}`);
}

export async function startResourceStack({
  onMismatch,
  withActivityLog = false,
  withApproval = true,
}: {
  onMismatch?: (difference: any) => void;
  withActivityLog?: boolean;
  withApproval?: boolean;
} = {}) {
  const realm = `resource-test-${randomUUID()}`;
  const database = realm.replaceAll('-', '_');
  const exchange = `${realm}.events`;
  const resourceQueue = `${realm}-resource`;
  const approvalQueue = `${realm}-approval`;
  const activityQueue = `${realm}-activity`;
  const keycloak =
    process.env.RESOURCE_E2E_KEYCLOAK_URL ?? 'http://127.0.0.1:18062';
  const mongo =
    process.env.RESOURCE_E2E_MONGO_URI ??
    'mongodb://admin:admin123@127.0.0.1:27062/?authSource=admin';
  const rabbitUri =
    process.env.RESOURCE_E2E_RABBITMQ_URI ??
    'amqp://guest:guest@127.0.0.1:56762';
  const dbUri = new URL(mongo);
  dbUri.pathname = `/${database}`;
  const children = [];
  const outputs = new Map();
  const users = {};
  let collecting = false;
  let lastRequest;
  let masterToken,
    registry,
    gateway,
    http,
    realmCreated = false,
    identityStarted = false,
    approvalStarted = false;

  async function master(url, method = 'GET', body) {
    const response = await fetch(`${keycloak}/admin/${url}`, {
      method,
      headers: {
        authorization: `Bearer ${masterToken}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000),
    });
    assert.ok(
      response.ok,
      `Keycloak fixture ${method} ${url}: ${response.status}`,
    );
    return response;
  }
  async function close() {
    const errors = [];
    const cleanup = async (action) => {
      try {
        await action();
      } catch (error) {
        errors.push(error);
      }
    };
    if (http) await cleanup(() => http.close());
    if (gateway) {
      gateway.discovery.close();
      await cleanup(() => gateway.transport.close());
    }
    for (const child of children.reverse())
      if (child.exitCode === null && child.signalCode === null) {
        await cleanup(async () => {
          const exited = once(child, 'exit');
          child.kill('SIGTERM');
          const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
          try {
            await exited;
          } finally {
            clearTimeout(timer);
          }
        });
      }
    if (registry) await cleanup(() => registry.close());
    if (identityStarted)
      await cleanup(async () => {
        const broker = await amqp.connect(rabbitUri);
        try {
          const channel = await broker.createChannel();
          try {
            await channel.deleteQueue(realm);
            await channel.deleteQueue(`${realm}.dlq`);
            await channel.deleteExchange(`${realm}.dlx`);
            await channel.deleteQueue(resourceQueue);
            await channel.deleteQueue(`${resourceQueue}.dlq`);
            await channel.deleteExchange(`${resourceQueue}.dlx`);
            if (approvalStarted) {
              await channel.deleteQueue(approvalQueue);
              await channel.deleteQueue(`${approvalQueue}.dlq`);
              await channel.deleteExchange(`${approvalQueue}.dlx`);
            }
            if (withActivityLog) {
              await channel.deleteQueue(activityQueue);
              await channel.deleteQueue(`${activityQueue}.dlq`);
              await channel.deleteExchange(`${activityQueue}.dlx`);
            }
            await channel.deleteExchange(exchange);
          } finally {
            await channel.close();
          }
        } finally {
          await broker.close();
        }
      });
    if (realmCreated) await cleanup(() => master(`realms/${realm}`, 'DELETE'));
    await cleanup(async () => {
      const connection = await createConnection(dbUri.toString(), {
        serverSelectionTimeoutMS: 3000,
      }).asPromise();
      try {
        await connection.dropDatabase();
      } finally {
        await connection.close();
      }
    });
    if (errors.length)
      throw new AggregateError(errors, 'Disposable E2E cleanup failed');
  }

  async function request(
    method,
    url,
    actor,
    body,
    status = 200,
    code,
    headers = {},
  ) {
    const response = await http.inject({
      method,
      url,
      headers: {
        ...(actor ? { authorization: `Bearer ${users[actor].token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { payload: body }),
    });
    // Keep reproduction data useful without printing JWTs or authentication headers.
    lastRequest = {
      method,
      url,
      actor,
      body,
      idempotencyKey: headers['idempotency-key'],
      expectedStatus: status,
      expectedCode: code,
      actualStatus: response.statusCode,
      response: response.body,
    };
    const value = response.statusCode === 204 ? undefined : response.json();
    if (collecting && onMismatch) {
      if (response.statusCode !== status || (code && value?.code !== code))
        onMismatch(lastRequest);
    } else {
      assert.equal(response.statusCode, status, JSON.stringify(lastRequest));
      if (code) assert.equal(value?.code, code, JSON.stringify(lastRequest));
    }
    return value;
  }
  try {
    await until(
      async () =>
        (
          await fetch(
            `${keycloak}/realms/master/.well-known/openid-configuration`,
          )
        ).ok,
      'test Keycloak',
    );
    const response = await fetch(
      `${keycloak}/realms/master/protocol/openid-connect/token`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: 'admin-cli',
          grant_type: 'password',
          username: process.env.RESOURCE_E2E_ADMIN ?? 'admin',
          password: process.env.RESOURCE_E2E_ADMIN_PASSWORD ?? 'admin',
        }),
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.equal(response.status, 200, 'Disposable realm admin login');
    masterToken = (await response.json()).access_token;
    const fixture = JSON.parse(
      readFileSync(
        path.join(sibling('w-identity'), 'fixtures/pm-realm.json'),
        'utf8',
      ),
    );
    fixture.realm = realm;
    // Password grant is enabled only on this disposable realm to obtain real test JWTs.
    fixture.clients.find(
      (client) => client.clientId === 'pm-web',
    ).directAccessGrantsEnabled = true;
    for (const username of ['admin', 'senior', 'memberA', 'memberB', 'memberC'])
      fixture.users.push({
        username: `e2e-${username.toLowerCase()}`,
        enabled: true,
        emailVerified: true,
        email: `${username.toLowerCase()}@example.invalid`,
        firstName: username,
        lastName: 'Resource',
        credentials: [{ type: 'password', value: password, temporary: false }],
      });
    await master('realms', 'POST', fixture);
    realmCreated = true;
    for (const actor of ['admin', 'senior', 'memberA', 'memberB', 'memberC']) {
      const accounts = await (
        await master(
          `realms/${realm}/users?username=e2e-${actor.toLowerCase()}&exact=true`,
        )
      ).json();
      assert.equal(accounts.length, 1, `Test fixture ${actor} exists`);
      users[actor] = { id: accounts[0].id };
    }
    const { createRegistryApp } =
      await import('../../../service-discovery/dist/create-app.js');
    const registryPort = Number(process.env.RESOURCE_E2E_REGISTRY_PORT ?? (await freePort()));
    registry = await createRegistryApp(
      { config: { port: registryPort, leaseTtlMs: 5000, bodyLimit: '64kb' } },
      false,
    );
    await registry.listen(registryPort, '127.0.0.1');
    const registryUrl = `http://127.0.0.1:${registryPort}`;
    const environment = {
      ...process.env,
      NODE_ENV: 'test',
      HEALTH_HOST: '127.0.0.1',
      SERVICE_ADVERTISE_HOST: '127.0.0.1',
      REGISTRY_URL: registryUrl,
      MONGODB_URI: dbUri.toString(),
      APP_TIMEZONE: 'Asia/Ho_Chi_Minh',
      KEYCLOAK_URL: keycloak,
      KEYCLOAK_REALM: realm,
      KEYCLOAK_ISSUER: `${keycloak}/realms/${realm}`,
      KEYCLOAK_CLIENT_ID: 'identity-service',
      KEYCLOAK_CLIENT_SECRET: 'dev-identity-secret',
      RABBITMQ_URI: rabbitUri,
      RABBITMQ_QUEUE: realm,
      RABBITMQ_EXCHANGE: exchange,
      RABBITMQ_DLX: `${realm}.dlx`,
      RABBITMQ_DLQ: `${realm}.dlq`,
      RABBITMQ_RETRY_DELAYS_MS: 'none',
      USERS_COLLECTION: 'users',
      USERS_ID_FIELD: 'keycloakUserId',
      BOOTSTRAP_ADMIN_USER_ID: users.admin.id,
    };
    async function startWorker(name: string, hostKey: string) {
      const port = await freePort();
      const healthPort = await freePort();
      const directory = sibling(name);
      const serviceQueue =
        name === 'w-resource-management'
          ? resourceQueue
          : name === 'w-manage-approval'
            ? approvalQueue
            : name === 'w-activity-log'
              ? activityQueue
              : undefined;
      if (name === 'w-manage-approval') approvalStarted = true;
      const child = spawn(
        process.execPath,
        [path.join(directory, 'dist/main.js')],
        {
          cwd: directory,
          env: {
            ...environment,
            PORT: String(port),
            HEALTH_PORT: String(healthPort),
            [hostKey]: '127.0.0.1',
            SERVICE_NAME: name,
            SERVICE_INSTANCE_ID: `${realm}-${name}`,
            ...(name === 'w-resource-management'
              ? { RABBITMQ_COMMAND_TARGETS: `w-manage-approval=${approvalQueue}` }
              : {}),
            ...(serviceQueue
              ? {
                  RABBITMQ_QUEUE: serviceQueue,
                  RABBITMQ_DLX: `${serviceQueue}.dlx`,
                  RABBITMQ_DLQ: `${serviceQueue}.dlq`,
                }
              : {}),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      children.push(child);
      outputs.set(name, '');
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (chunk) =>
          outputs.set(name, (outputs.get(name) + chunk).slice(-12000)),
        );
      await until(
        async () => {
          assert.equal(
            child.exitCode,
            null,
            `${name} exited: ${outputs.get(name)}`,
          );
          return (
            await fetch(`http://127.0.0.1:${healthPort}/health/ready`, {
              signal: AbortSignal.timeout(1000),
            })
          ).ok;
        },
        `${name} ready; ${outputs.get(name)}`,
      );
      if (name === 'w-identity') identityStarted = true;
    }
    const workers = [
      ['w-identity', 'IDENTITY_HOST'],
      ['w-authorization', 'AUTHORIZATION_HOST'],
      ['w-resource-management', 'RESOURCE_HOST'],
      ...(withApproval ? [['w-manage-approval', 'APPROVAL_HOST']] : []),
      ...(withActivityLog ? [['w-activity-log', 'ACTIVITY_LOG_HOST']] : []),
    ];
    for (const [name, hostKey] of workers) {
      await startWorker(name, hostKey);
    }
    // Activity log consumes events via catch-all binding; approval uses direct commands (no manual approval bindings).
    const bindBroker = await amqp.connect(rabbitUri);
    try {
      const bindChannel = await bindBroker.createChannel();
      try {
        await bindChannel.assertExchange(exchange, 'topic', { durable: true });
        if (withActivityLog) {
          await bindChannel.bindQueue(activityQueue, exchange, '#');
        }
      } finally {
        await bindChannel.close();
      }
    } finally {
      await bindBroker.close();
    }
    const { buildGateway } = gatewayRequire('./dist/gateway/bootstrap.js');
    const { createGatewayApp } = gatewayRequire('./dist/create-app.js');
    gateway = await buildGateway({
      project: 'identity',
      auth: { issuer: `${keycloak}/realms/${realm}`, audience: 'w-identity' },
      authz: { cacheTtlMs: 1, cacheMaxEntries: 100 },
      specPath: path.join(sibling('api-gateway'), 'specs/identity/openapi.yml'),
      specsDir: path.join(sibling('api-gateway'), 'specs'),
      discovery: { url: registryUrl, pollIntervalMs: 100 },
      rpcTimeoutMs: 10000,
      bodyLimit: 1048576,
      failoverMaxAttempts: 1,
      port: 0,
    });
    for (const operation of [
      'identity.me.get',
      'authorization.access.resolve',
      'resource.projects.list',
      ...(withApproval ? ['approval.inbox.list'] : []),
      ...(withActivityLog ? ['activity.list'] : []),
    ])
      await until(
        async () => (await gateway.discovery.resolve(operation)).length === 1,
        `registry registration for ${operation}`,
      );
    async function startApproval() {
      if (approvalStarted) return;
      await startWorker('w-manage-approval', 'APPROVAL_HOST');
      for (const operation of [
        'approval.inbox.list',
        'approval.approve',
        'approval.reject',
      ]) {
        await until(
          async () => (await gateway.discovery.resolve(operation)).length === 1,
          `registry registration for ${operation}`,
        );
      }
    }
    http = await createGatewayApp(gateway);
    await http.init();
    for (const actor of Object.keys(users)) {
      const tokenResponse = await fetch(
        `${keycloak}/realms/${realm}/protocol/openid-connect/token`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: 'pm-web',
            grant_type: 'password',
            username: `e2e-${actor.toLowerCase()}`,
            password,
          }),
          signal: AbortSignal.timeout(10000),
        },
      );
      assert.equal(tokenResponse.status, 200, `Real JWT for ${actor}`);
      users[actor].token = (await tokenResponse.json()).access_token;
    }
    // Role assignments go through the gateway, never directly into Mongo.
    for (const actor of ['senior', 'memberA', 'memberB', 'memberC'])
      await request('PUT', `/users/${users[actor].id}/role`, 'admin', {
        roleKey: actor === 'senior' ? 'senior-manager' : 'member',
      });
    collecting = true;
    return {
      users,
      request,
      close,
      startApproval,
      mongoUri: dbUri.toString(),
      rabbitUri,
      exchange,
      resourceQueue,
      approvalQueue,
      activityQueue: withActivityLog ? activityQueue : undefined,
      get lastRequest() {
        return lastRequest;
      },
    };
  } catch (error) {
    const diagnostics = [...outputs]
      .map(([name, output]) => `${name}: ${output}`)
      .join('\n');
    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `E2E setup failed\n${diagnostics}`,
      );
    }
    throw new Error(`E2E setup failed: ${error.message}\n${diagnostics}`, {
      cause: error,
    });
  }
}
