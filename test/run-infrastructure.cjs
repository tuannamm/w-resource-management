const { spawnSync } = require('node:child_process');
const { resolve } = require('node:path');

const mode = process.argv[2];
if (!['integration', 'e2e'].includes(mode)) {
  throw new Error('Expected integration or e2e');
}
// Each suite acquires its own database/vhost through test-infra.
const result = spawnSync(
  process.execPath,
  [require.resolve('@lib-infrastructure/jest-preset/run-jest'), '--config',
    resolve(`jest.${mode}.config.cjs`), '--maxWorkers=2'],
  { stdio: 'inherit', env: process.env },
);
process.exitCode = result.status ?? 1;
