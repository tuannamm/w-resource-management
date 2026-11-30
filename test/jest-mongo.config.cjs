module.exports = {
  rootDir: '..',
  testMatch: ['<rootDir>/test/**/*.mongo.ts'],
  transform: { '^.+\\.ts$': 'ts-jest' },
  testEnvironment: 'node',
};
