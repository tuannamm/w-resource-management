import { Project } from '../../domain/project/project';
import {
  ServiceRpcError,
  ServiceRpcRemoteError,
} from '@org/service-discovery-client';
import { DiscoveredActivityLogClient } from '../../infrastructure/activity-log.client';
import { ListProjectActivitiesHandler } from './project-activities';
const project = Project.reconstitute({
  id: 'p',
  managerId: 'manager',
  members: [{ userId: 'member' }],
});
const page = {
  items: [],
  pageInfo: {
    limit: 20,
    hasNext: false,
    hasPrev: false,
    nextCursor: null,
    prevCursor: null,
  },
};
function fixture() {
  const list = jest.fn(async () => page);
  const handler = new ListProjectActivitiesHandler(
    { find: async () => project } as never,
    { list },
  );
  return { handler, list };
}
it.each(['member', 'manager'])(
  'allows %s and returns the unchanged keyset page',
  async (userId) => {
    const { handler, list } = fixture();
    expect(
      await handler.execute({ userId, permissions: new Set() }, {
        projectId: 'p',
        actorId: 'actor',
        type: 'task',
        action: 'completed',
        targetType: 'task',
        targetId: 't',
        from: '2026-01-01',
        to: '2026-12-01',
        limit: 20,
        cursor: 'abc',
        sort: 'occurredAt',
        order: 'desc',
        kind: 'undefined',
      } as never),
    ).toBe(page);
    expect(list).toHaveBeenCalledWith({
      projectId: 'p',
      actorId: 'actor',
      type: 'task',
      action: 'completed',
      targetType: 'task',
      targetId: 't',
      from: '2026-01-01',
      to: '2026-12-01',
      limit: 20,
      cursor: 'abc',
      sort: 'occurredAt',
      order: 'desc',
      kind: 'defined',
    });
  },
);
it('rejects outsiders before calling activity-log', async () => {
  const { handler, list } = fixture();
  await expect(
    handler.execute(
      { userId: 'outsider', permissions: new Set() },
      { projectId: 'p' },
    ),
  ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
  expect(list).not.toHaveBeenCalled();
});
it('allows projects:read-all', async () => {
  const { handler } = fixture();
  expect(
    await handler.execute(
      { userId: 'outsider', permissions: new Set(['projects:read-all']) },
      { projectId: 'p' },
    ),
  ).toBe(page);
});
it('rejects nonexistent projects', async () => {
  const list = jest.fn();
  const handler = new ListProjectActivitiesHandler(
    { find: async () => null } as never,
    { list },
  );
  await expect(
    handler.execute(
      { userId: 'member', permissions: new Set() },
      { projectId: 'missing' },
    ),
  ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
  expect(list).not.toHaveBeenCalled();
});

describe('DiscoveredActivityLogClient error mapping', () => {
  function makeClient(sendImpl: () => Promise<unknown>) {
    const client = new DiscoveredActivityLogClient({
      get: () => 'http://localhost:8500',
    } as never);
    (client as any).rpc = { send: jest.fn(sendImpl), close: jest.fn() };
    return client;
  }

  it('maps downstream 400 ServiceRpcRemoteError to VALIDATION_ERROR', async () => {
    const client = makeClient(async () => {
      throw new ServiceRpcRemoteError(400, 'INVALID_CURSOR', 'Invalid cursor', {
        field: 'cursor',
      });
    });
    await expect(client.list({ projectId: 'p' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Invalid cursor',
      details: { field: 'cursor' },
    });
  });

  it('sanitizes network/unavailable errors to DEPENDENCY_UNAVAILABLE', async () => {
    const client = makeClient(async () => {
      throw new ServiceRpcError('RPC_UNAVAILABLE', 'Service RPC unavailable');
    });
    await expect(client.list({ projectId: 'p' })).rejects.toMatchObject({
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Activity service unavailable',
    });
  });
});
