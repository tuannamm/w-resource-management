import { parseGatewayInput } from '@lib-infrastructure/gateway-rpc/worker';
import { ListProjectActivitiesInput } from './project-activities.dto';
const projectId = '00000000-0000-4000-8000-000000000001';
it('uses the shared activities cursor defaults', () => {
  expect(
    parseGatewayInput(ListProjectActivitiesInput, { projectId }),
  ).toMatchObject({ projectId, sort: 'occurredAt', order: 'desc', limit: 20 });
});
it.each([
  { kind: 'undefined' },
  { targetId: 't' },
  { sort: 'title' },
  { order: 'asc' },
  { limit: 101 },
  { from: 'bad' },
  { to: 'bad' },
])('rejects invalid or privileged input %j', (patch) => {
  expect(() =>
    parseGatewayInput(ListProjectActivitiesInput, { projectId, ...patch }),
  ).toThrow();
});
it('accepts filters, paired targets, ISO dates and cursor', () => {
  expect(
    parseGatewayInput(ListProjectActivitiesInput, {
      projectId,
      targetType: 'task',
      targetId: 't',
      from: '2026-01-01T00:00:00Z',
      to: '2026-12-01T00:00:00Z',
      cursor: 'abc',
      limit: 100,
    }),
  ).toMatchObject({
    targetType: 'task',
    targetId: 't',
    cursor: 'abc',
    limit: 100,
  });
});
