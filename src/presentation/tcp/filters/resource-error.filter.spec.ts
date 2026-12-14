import { TIME_TRACKING_DOMAIN_STATUS } from '../time-tracking/domain-status';
import { DatabaseError } from '@lib-infrastructure/database';
import { PaginationError } from '@lib-infrastructure/pagination';
import { type ArgumentsHost } from '@nestjs/common';
import { firstValueFrom } from 'rxjs';
import {
  ApplicationError,
  FileStorageError,
} from '../../../application/errors/application-error';
import { DomainError } from '../../../domain/errors/domain-error';
import { ResourceErrorFilter, rpcError } from './resource-error.filter';

describe('resource RPC errors', () => {
  it('maps unknown domain codes to 400', () => {
    expect(
      rpcError(new DomainError('INVALID_PROJECT', 'Invalid project')),
    ).toEqual({
      statusCode: 400,
      code: 'INVALID_PROJECT',
      message: 'Invalid project',
    });
    expect(rpcError(new DomainError('toString', 'Invalid'))?.statusCode).toBe(
      400,
    );
  });

  it.each([
    'INVALID_TRANSITION',
    'MEMBER_HAS_TASKS',
    'APPROVAL_PENDING',
    'SENIOR_MANAGER_NOT_ALLOWED',
  ])(
    'maps %s to 409',
    (code) => {
      expect(rpcError(new DomainError(code, 'Conflict'))).toEqual({
        statusCode: 409,
        code,
        message: 'Conflict',
      });
    },
  );

  it('maps application errors with their details', () => {
    expect(
      rpcError(new ApplicationError('NOT_FOUND', 'Not found', { id: '1' })),
    ).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Not found',
      details: { id: '1' },
    });
  });

  it.each([
    [422, 'FILE_TOO_LARGE', 'File exceeds limit', { maxSizeBytes: 26214400 }],
    [410, 'FILE_UPLOAD_EXPIRED', 'Upload expired', undefined],
    [409, 'FILE_OWNER_DELETED', 'Owner was deleted', undefined],
    [409, 'FILE_UPLOAD_MISSING', 'Missing upload', undefined],
    [404, 'FILE_NOT_FOUND', 'File not found', undefined],
    [503, 'SERVICE_UNAVAILABLE', 'File storage service unavailable', undefined],
  ])(
    'preserves FileStorageError(%s, %s) through rpcError and ResourceErrorFilter',
    async (statusCode, code, message, details) => {
      const error = new FileStorageError(statusCode, code, message, details);
      expect(rpcError(error)).toEqual({
        statusCode,
        code,
        message,
        ...(details ? { details } : {}),
      });
      jest.spyOn(console, 'warn').mockImplementation();
      const host = {
        switchToRpc: () => ({ getData: () => ({}), getContext: () => ({}) }),
      } as unknown as ArgumentsHost;
      await expect(
        firstValueFrom(new ResourceErrorFilter().catch(error, host)),
      ).rejects.toEqual({
        statusCode,
        code,
        message,
        ...(details ? { details } : {}),
      });
    },
  );

  it('maps a used idempotency key to 409', () => {
    expect(
      rpcError(new DomainError('IDEMPOTENCY_KEY_USED', 'Key already used')),
    ).toEqual({
      statusCode: 409,
      code: 'IDEMPOTENCY_KEY_USED',
      message: 'Key already used',
    });
  });

  it('maps database failures to 503', () => {
    expect(rpcError(new DatabaseError())).toEqual({
      statusCode: 503,
      code: 'DEPENDENCY_UNAVAILABLE',
      message: 'Database storage unavailable',
    });
  });

  it('routes client PaginationError to 400 and INVALID_SPEC to 500 without leaking details through ResourceErrorFilter', async () => {
    jest.spyOn(console, 'warn').mockImplementation();
    const host = {
      switchToRpc: () => ({ getData: () => ({}), getContext: () => ({}) }),
    } as unknown as ArgumentsHost;
    await expect(
      firstValueFrom(
        new ResourceErrorFilter().catch(
          new PaginationError('CURSOR_MISMATCH', 'Cursor mismatch'),
          host,
        ),
      ),
    ).rejects.toEqual({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'Cursor mismatch',
      details: { reason: 'CURSOR_MISMATCH' },
    });
    await expect(
      firstValueFrom(
        new ResourceErrorFilter().catch(
          new PaginationError(
            'INVALID_SPEC',
            'Sort field "name" is null on doc-secret-id',
          ),
          host,
        ),
      ),
    ).rejects.toEqual({
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'Internal resource service error',
    });
  });

  it('does not map unexpected errors', () => {
    expect(rpcError(new Error('secret'))).toBeUndefined();
  });

  it('returns the mapped error through the RPC filter', async () => {
    jest.spyOn(console, 'warn').mockImplementation();
    const host = {
      switchToRpc: () => ({ getData: () => ({}), getContext: () => ({}) }),
    } as unknown as ArgumentsHost;
    await expect(
      firstValueFrom(
        new ResourceErrorFilter().catch(
          new DomainError('INVALID_TRANSITION', 'Conflict'),
          host,
        ),
      ),
    ).rejects.toEqual({
      statusCode: 409,
      code: 'INVALID_TRANSITION',
      message: 'Conflict',
    });
  });
});

// Both controller groups use this exact mapping, including shared error codes.
it.each(Object.entries(TIME_TRACKING_DOMAIN_STATUS))(
  'maps integrated time-tracking %s to %s',
  (code, statusCode) => {
    expect(rpcError(new DomainError(code, 'Safe message'))).toEqual({
      statusCode,
      code,
      message: 'Safe message',
    });
  },
);
it('preserves range validation fields through the common filter', () => {
  expect(
    rpcError(
      new DomainError('VALIDATION_ERROR', 'Invalid range', {
        fields: ['from', 'to'],
      }),
    ),
  ).toMatchObject({ statusCode: 400, details: { fields: ['from', 'to'] } });
});
