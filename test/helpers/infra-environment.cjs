const { TestEnvironment } = require('jest-environment-node');

module.exports = class InfraEnvironment extends TestEnvironment {
  async handleTestEvent(event) {
    if (event.name === 'run_finish') {
      await this.global.cleanupIntegrationInfra?.();
    }
  }
};
