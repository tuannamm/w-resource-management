const base = require('./jest.config.cjs');

module.exports = {
  ...base,
  testEnvironment: '<rootDir>/test/helpers/infra-environment.cjs',
  setupFilesAfterEnv: ['<rootDir>/test/helpers/integration-infra.ts'],
  testMatch: ['<rootDir>/**/**/*.integration.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
};
