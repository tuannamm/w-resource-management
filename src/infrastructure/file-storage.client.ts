import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ServiceRpcClient,
  ServiceRpcRemoteError,
} from '@org/service-discovery-client';
import { FileStorageError } from '../application/errors/application-error';
import type {
  DeleteFileInput,
  FileDownloadUrl,
  FileDownloadUrlInput,
  FileLimits,
  FileOwnerScope,
  FileStoragePort,
  FileTargetInput,
  FileView,
  PreparedFileUpload,
  PrepareFileUploadInput,
} from '../application/ports/file-storage.ports';

const FILE_SERVICE_NAME = 'w-file-management';

/** ServiceRpcClient adapter for calling w-file-management over discovered TCP RPC. */
@Injectable()
export class DiscoveredFileStorageClient
  implements FileStoragePort, OnModuleDestroy
{
  private readonly rpc: ServiceRpcClient;

  constructor(config: ConfigService) {
    this.rpc = new ServiceRpcClient({
      registryUrl:
        config.get<string>('REGISTRY_URL') ?? 'http://localhost:8500',
    });
  }

  prepareUpload(input: PrepareFileUploadInput): Promise<PreparedFileUpload> {
    return this.call<PrepareFileUploadInput, PreparedFileUpload>(
      'file.prepare_upload',
      input,
    );
  }

  confirmUpload(input: FileTargetInput): Promise<FileView> {
    return this.call<FileTargetInput, FileView>('file.confirm_upload', input);
  }

  list(input: FileOwnerScope): Promise<FileView[]> {
    return this.call<FileOwnerScope, FileView[]>('file.list', input);
  }

  limits(): Promise<FileLimits> {
    return this.call<Record<string, never>, FileLimits>('file.limits', {});
  }

  downloadUrl(input: FileDownloadUrlInput): Promise<FileDownloadUrl> {
    return this.call<FileDownloadUrlInput, FileDownloadUrl>(
      'file.download_url',
      input,
    );
  }

  delete(input: DeleteFileInput): Promise<null> {
    return this.call<DeleteFileInput, null>('file.delete', input);
  }

  private async call<TRequest, TResponse>(
    pattern: string,
    input: TRequest,
  ): Promise<TResponse> {
    try {
      return await this.rpc.send<TRequest, TResponse>(
        FILE_SERVICE_NAME,
        pattern,
        input,
      );
    } catch (error) {
      if (
        error instanceof ServiceRpcRemoteError &&
        Number.isInteger(error.statusCode) &&
        error.statusCode >= 400 &&
        error.statusCode <= 599 &&
        typeof error.remoteCode === 'string' &&
        error.remoteCode.trim().length > 0
      ) {
        const details =
          error.details &&
          typeof error.details === 'object' &&
          !Array.isArray(error.details)
            ? (error.details as Record<string, unknown>)
            : undefined;
        throw new FileStorageError(
          error.statusCode,
          error.remoteCode,
          error.message,
          details,
        );
      }
      throw new FileStorageError(
        503,
        'SERVICE_UNAVAILABLE',
        'File storage service unavailable',
      );
    }
  }

  onModuleDestroy(): void {
    this.rpc.close();
  }
}
