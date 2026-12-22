import {
  acquireTestInfra,
  type TestInfraScope,
} from '@lib-infrastructure/jest-preset/test-infra';

let infra: TestInfraScope | undefined;
const saved = {
  W1_MONGO_URI: process.env.W1_MONGO_URI,
  TIME_TRACKING_MONGO_URI: process.env.TIME_TRACKING_MONGO_URI,
  RESOURCE_INTEGRATION_RABBITMQ_URI:
    process.env.RESOURCE_INTEGRATION_RABBITMQ_URI,
};

// setupFilesAfterEnv runs once per file, before that file registers its hooks.
beforeAll(async () => {
  const suite = expect.getState().testPath?.split('/').pop() ?? 'integration';
  infra = await acquireTestInfra({
    project: 'w-resource-management',
    suite,
    services: [
      'approval-flow',
      'list-views',
      'type-catalog',
      'task-due-soon',
      'task-comment',
      'resource-commands',
      'task-completion',
      'notification-fact-events',
      'dashboard-facts',
      'senior-manager-membership',
      'task-review-manager-race',
      'task-assign-member-race',
      'timesheet-budget',
    ].some((name) => suite.startsWith(name))
      ? ['mongo', 'rabbitmq']
      : ['mongo'],
  });
  process.env.W1_MONGO_URI = infra.mongo!.uri;
  process.env.TIME_TRACKING_MONGO_URI = infra.mongo!.uri;
  if (infra.rabbitmq)
    process.env.RESOURCE_INTEGRATION_RABBITMQ_URI = infra.rabbitmq.uri;
}, 150_000);

// The environment calls this after every suite hook has closed its connections.
(globalThis as any).cleanupIntegrationInfra = async () => {
  try {
    await infra?.cleanup();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
};
