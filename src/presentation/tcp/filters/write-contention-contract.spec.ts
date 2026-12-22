import { WriteContentionError } from '@lib-infrastructure/database';
import { firstValueFrom } from 'rxjs';
import type { ArgumentsHost } from '@nestjs/common';
import { ResourceErrorFilter } from './resource-error.filter';

it('preserves the database contention error contract through the shared RPC filter', async () => {
  const error = new WriteContentionError(3, 100, new Error('private driver details'));
  const host = {
    switchToRpc: () => ({ getData: () => ({}), getContext: () => ({}) }),
  } as unknown as ArgumentsHost;
  await expect(firstValueFrom(new ResourceErrorFilter().catch(error, host)))
    .rejects.toEqual({
      statusCode: 503,
      code: 'WRITE_CONTENTION',
      message: 'This item is busy. Please try again.',
    });
});
