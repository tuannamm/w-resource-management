const path = require('node:path');
module.exports = {
  rootDir: path.resolve(__dirname, '..'),
  testEnvironment: 'node',
  transform: {},
  testMatch: ['<rootDir>/test/resource.e2e.spec.mjs'],
  restoreMocks: true,
};
