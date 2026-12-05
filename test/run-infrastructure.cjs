const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const mode = process.argv[2];
const ids = [];
const env = { ...process.env };
const label = process.env.AO_SESSION_ID || `jest-${randomUUID()}`;
function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`docker ${args[0]} failed: ${result.stderr}`);
  return result.stdout.trim();
}
function start(image, port, options = [], command = []) {
  const id = docker(['run', '-d', '--rm', '--label', `ao.session=${label}`, '-p', `127.0.0.1::${port}`, ...options, image, ...command]);
  ids.push(id);
  const mapping = docker(['port', id, `${port}/tcp`]);
  return Number(mapping.split(':').pop());
}
async function wait(check, label) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    try { if (await check()) return; } catch {}
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
(async () => {
  try {
    const mongo = start('mongo:8', 27017);
    const uri = `mongodb://127.0.0.1:${mongo}/`;
    Object.assign(env, { IDENTITY_TEST_MONGO_URI: uri, AUTHORIZATION_TEST_MONGO_URI: uri, W1_MONGO_URI: uri + 'resource_w1_test', TIME_TRACKING_MONGO_URI: uri });
    const { MongoClient } = require('mongodb');
    await wait(async () => { const client = new MongoClient(uri, { serverSelectionTimeoutMS: 500 }); try { await client.connect(); return true; } finally { await client.close(); } }, 'MongoDB');
    if (mode === 'e2e') {
      const rabbit = start('rabbitmq:3.13-management', 5672);
      const keycloak = start('quay.io/keycloak/keycloak:26.0', 8080, ['-e', 'KEYCLOAK_ADMIN=admin', '-e', 'KEYCLOAK_ADMIN_PASSWORD=admin'], ['start-dev']);
      const keycloakUrl = `http://127.0.0.1:${keycloak}`;
      Object.assign(env, { IDENTITY_TEST_KEYCLOAK_URL: keycloakUrl, RESOURCE_E2E_KEYCLOAK_URL: keycloakUrl, RESOURCE_E2E_MONGO_URI: uri, IDENTITY_TEST_RABBITMQ_URI: `amqp://guest:guest@127.0.0.1:${rabbit}`, RESOURCE_E2E_RABBITMQ_URI: `amqp://guest:guest@127.0.0.1:${rabbit}` });
      await wait(async () => (await fetch(`${keycloakUrl}/realms/master/.well-known/openid-configuration`)).ok, 'Keycloak');
      const amqp = require('amqplib');
      await wait(async () => { const c = await amqp.connect(env.IDENTITY_TEST_RABBITMQ_URI); await c.close(); return true; }, 'RabbitMQ');
    }
    const result = spawnSync(process.execPath, [require.resolve('@lib-infrastructure/jest-preset/run-jest'), '--config', resolve(`jest.${mode}.config.cjs`), '--runInBand'], { stdio: 'inherit', env });
    process.exitCode = result.status ?? 1;
  } finally { for (const id of ids.reverse()) spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
