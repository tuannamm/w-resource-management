import 'reflect-metadata';
import {
  findGatewayRpcIssues,
  parseGatewayInput,
} from '@lib-infrastructure/gateway-rpc/worker';
import { DashboardController } from './dashboard.controller';
import { DashboardSnapshotInput } from './dto/dashboard.dto';

const parse = (input: object) =>
  parseGatewayInput(DashboardSnapshotInput, input);

it('validates the snapshot input and caps the page size at 500', () => {
  expect(findGatewayRpcIssues([DashboardController])).toEqual([]);
  expect(parse({ kind: 'tasks' })).toEqual({ kind: 'tasks' });
  expect(parse({ kind: 'timeEntries', cursor: 'a', limit: 500 })).toEqual({
    kind: 'timeEntries',
    cursor: 'a',
    limit: 500,
  });
  for (const bad of [
    {},
    { kind: 'taskCounts' },
    { kind: 'tasks', limit: 501 },
    { kind: 'tasks', limit: 0 },
    { kind: 'tasks', weeksBack: 52 },
  ])
    expect(() => parse(bad)).toThrow();
});
