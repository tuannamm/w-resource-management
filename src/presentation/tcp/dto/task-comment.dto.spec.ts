import 'reflect-metadata';
import { parseGatewayInput } from '@lib-infrastructure/gateway-rpc/worker';
import { ListTaskCommentsInput } from './task-comment.dto';
const taskId = '00000000-0000-4000-8000-000000000001';
it('accepts numeric query strings and retains the omitted default', () => {
  expect(
    parseGatewayInput(ListTaskCommentsInput, { taskId, limit: '50' }),
  ).toMatchObject({ limit: 50 });
  expect(
    parseGatewayInput(ListTaskCommentsInput, { taskId }).limit,
  ).toBeUndefined();
});
it.each(['', '1e2', '1.5', '101', '0', null, true])(
  'rejects invalid limit %p',
  (limit) => {
    expect(() =>
      parseGatewayInput(ListTaskCommentsInput, { taskId, limit }),
    ).toThrow();
  },
);
