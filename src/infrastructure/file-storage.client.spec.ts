import {
  ServiceRpcError,
  ServiceRpcRemoteError,
} from '@org/service-discovery-client';
import { FileStorageError } from '../application/errors/application-error';
import { DiscoveredFileStorageClient } from './file-storage.client';

function makeClient(sendImpl: (...args: unknown[]) => Promise<unknown>) {
  const client = new DiscoveredFileStorageClient({
    get: () => 'http://localhost:8500',
  } as never);
  const rpc = { send: jest.fn(sendImpl), close: jest.fn() };
  (client as unknown as { rpc: typeof rpc }).rpc = rpc;
  return { client, rpc };
}

describe('DiscoveredFileStorageClient', () => {
  const scope = {
    ownerType: 'task',
    ownerId: 'fm-task-1',
  };

  it('calls w-file-management with exact RPC patterns for all operations including limits and expectedUploadedBy', async () => {
    const response = { ok: true };
    const { client, rpc } = makeClient(async () => response);

    await expect(
      client.prepareUpload({
        ...scope,
        actorId: 'fm-actor-1',
        fileName: 'fm-doc.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
      }),
    ).resolves.toBe(response);
    expect(rpc.send).toHaveBeenLastCalledWith(
      'w-file-management',
      'file.prepare_upload',
      {
        ...scope,
        actorId: 'fm-actor-1',
        fileName: 'fm-doc.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 2048,
      },
    );

    await expect(
      client.confirmUpload({ ...scope, fileId: 'fm-file-1' }),
    ).resolves.toBe(response);
    expect(rpc.send).toHaveBeenLastCalledWith(
      'w-file-management',
      'file.confirm_upload',
      { ...scope, fileId: 'fm-file-1' },
    );

    await expect(client.list(scope)).resolves.toBe(response);
    expect(rpc.send).toHaveBeenLastCalledWith(
      'w-file-management',
      'file.list',
      scope,
    );

    await expect(client.limits()).resolves.toBe(response);
    expect(rpc.send).toHaveBeenLastCalledWith(
      'w-file-management',
      'file.limits',
      {},
    );

    await expect(
      client.downloadUrl({
        ...scope,
        fileId: 'fm-file-1',
        disposition: 'inline',
      }),
    ).resolves.toBe(response);
    expect(rpc.send).toHaveBeenLastCalledWith(
      'w-file-management',
      'file.download_url',
      { ...scope, fileId: 'fm-file-1', disposition: 'inline' },
    );

    await expect(
      client.delete({ ...scope, fileId: 'fm-file-1' }),
    ).resolves.toBe(response);
    expect(rpc.send).toHaveBeenLastCalledWith(
      'w-file-management',
      'file.delete',
      { ...scope, fileId: 'fm-file-1' },
    );

    await expect(
      client.delete({
        ...scope,
        fileId: 'fm-file-1',
        expectedUploadedBy: 'fm-user-1',
      }),
    ).resolves.toBe(response);
    expect(rpc.send).toHaveBeenLastCalledWith(
      'w-file-management',
      'file.delete',
      { ...scope, fileId: 'fm-file-1', expectedUploadedBy: 'fm-user-1' },
    );

    client.onModuleDestroy();
    expect(rpc.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    [400, 'VALIDATION_ERROR', 'Invalid input', { fields: ['fileName'] }],
    [404, 'FILE_NOT_FOUND', 'File not found', undefined],
    [409, 'FILE_OWNER_DELETED', 'Owner was deleted', undefined],
    [409, 'FILE_UPLOAD_MISSING', 'Object not uploaded', undefined],
    [410, 'FILE_UPLOAD_EXPIRED', 'Upload expired', undefined],
    [422, 'FILE_TYPE_NOT_ALLOWED', 'Mime not allowed', { mimeType: 'text/html' }],
    [422, 'FILE_TOO_LARGE', 'File exceeds limit', { maxSizeBytes: 26214400 }],
    [422, 'FILE_LIMIT_REACHED', 'Max files reached', { maxFilesPerOwner: 50 }],
  ])(
    'maps ServiceRpcRemoteError(%s, %s) to matching FileStorageError',
    async (statusCode, remoteCode, message, details) => {
      const { client } = makeClient(async () => {
        throw new ServiceRpcRemoteError(statusCode, remoteCode, message, details);
      });

      const caught = await client.list(scope).catch((err) => err);
      expect(caught).toBeInstanceOf(FileStorageError);
      expect(caught).toMatchObject({
        statusCode,
        code: remoteCode,
        message,
        details,
      });
    },
  );

  it('drops non-object or array details on remote errors', async () => {
    const { client } = makeClient(async () => {
      throw new ServiceRpcRemoteError(400, 'VALIDATION_ERROR', 'Bad', ['x']);
    });

    const caught = await client.list(scope).catch((err) => err);
    expect(caught).toBeInstanceOf(FileStorageError);
    expect(caught.details).toBeUndefined();
  });

  it.each([
    ['RPC_UNAVAILABLE', new ServiceRpcError('RPC_UNAVAILABLE', 'ECONNREFUSED')],
    ['RPC_TIMEOUT', new ServiceRpcError('RPC_TIMEOUT', 'Timed out')],
    ['SERVICE_NOT_FOUND', new ServiceRpcError('SERVICE_NOT_FOUND', 'Not found')],
    [
      'DISCOVERY_UNAVAILABLE',
      new ServiceRpcError('DISCOVERY_UNAVAILABLE', 'Registry down'),
    ],
    ['unexpected Error', new Error('socket hang up')],
    [
      'malformed remote error (status 200)',
      new ServiceRpcRemoteError(200, 'WEIRD', 'bad'),
    ],
    [
      'malformed remote error (blank code)',
      new ServiceRpcRemoteError(400, '   ', 'bad'),
    ],
  ])('maps %s to 503 SERVICE_UNAVAILABLE', async (_label, error) => {
    const { client } = makeClient(async () => {
      throw error;
    });

    await expect(client.list(scope)).rejects.toMatchObject({
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'File storage service unavailable',
    });
  });
});
