const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const {
  startMongoReplicaSet,
  withDatabaseName,
} = require('@lib-infrastructure/database/testing');
const mode = process.argv[2];
const ids = [];
const env = { ...process.env };
const prefix = (process.env.TEST_CONTAINER_PREFIX || 'rm1').trim();
const suffix = randomUUID().slice(0, 8);
const label = process.env.AO_SESSION_ID || `${prefix}-${suffix}`;
function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0)
    throw new Error(`docker ${args[0]} failed: ${result.stderr}`);
  return result.stdout.trim();
}
function start(image, port, name, options = [], command = []) {
  const id = docker([
    'run',
    '-d',
    '--rm',
    '--name',
    name,
    '--label',
    `ao.session=${label}`,
    '-p',
    `127.0.0.1::${port}`,
    ...options,
    image,
    ...command,
  ]);
  ids.push(id);
  const mapping = docker(['port', id, `${port}/tcp`]);
  return Number(mapping.split(':').pop());
}
async function wait(check, description) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${description}`);
}
(async () => {
  try {
    const mongo = await startMongoReplicaSet({ image: 'mongo:8', label });
    ids.push(mongo.containerId);
    try {
      docker(['rename', mongo.containerId, `${prefix}-mongo-${suffix}`]);
    } catch {}
    const uri = mongo.uri;
    Object.assign(env, {
      IDENTITY_TEST_MONGO_URI: uri,
      AUTHORIZATION_TEST_MONGO_URI: uri,
      W1_MONGO_URI: withDatabaseName(uri, 'resource_w1_test'),
      TIME_TRACKING_MONGO_URI: uri,
    });
    if (mode === 'integration' || mode === 'e2e') {
      const rabbit = start(
        'rabbitmq:3.13-management',
        5672,
        `${prefix}-rmq-${suffix}`,
      );
      const rabbitUri = `amqp://guest:guest@127.0.0.1:${rabbit}`;
      Object.assign(env, {
        RESOURCE_INTEGRATION_RABBITMQ_URI: rabbitUri,
        IDENTITY_TEST_RABBITMQ_URI: rabbitUri,
        RESOURCE_E2E_RABBITMQ_URI: rabbitUri,
      });
      const amqp = require('amqplib');
      await wait(async () => {
        const c = await amqp.connect(rabbitUri);
        await c.close();
        return true;
      }, 'RabbitMQ');
    }
    if (mode === 'e2e') {
      const keycloak = start(
        'quay.io/keycloak/keycloak:26.0',
        8080,
        `${prefix}-kc-${suffix}`,
        ['-e', 'KEYCLOAK_ADMIN=admin', '-e', 'KEYCLOAK_ADMIN_PASSWORD=admin'],
        ['start-dev'],
      );
      const keycloakUrl = `http://127.0.0.1:${keycloak}`;
      Object.assign(env, {
        IDENTITY_TEST_KEYCLOAK_URL: keycloakUrl,
        RESOURCE_E2E_KEYCLOAK_URL: keycloakUrl,
        RESOURCE_E2E_MONGO_URI: uri,
      });
      await wait(
        async () =>
          (
            await fetch(
              `${keycloakUrl}/realms/master/.well-known/openid-configuration`,
            )
          ).ok,
        'Keycloak',
      );
    }
    const result = spawnSync(
      process.execPath,
      [
        require.resolve('@lib-infrastructure/jest-preset/run-jest'),
        '--config',
        resolve(`jest.${mode}.config.cjs`),
        '--runInBand',
      ],
      { stdio: 'inherit', env },
    );
    process.exitCode = result.status ?? 1;
  } finally {
    for (const id of ids.reverse())
      spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
