import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ServiceRpcClient,
  ServiceRpcRemoteError,
} from '@org/service-discovery-client';
import type { Page } from '@lib-infrastructure/pagination';
import type {
  ActivityFilters,
  ActivityLogClient,
} from '../presentation/cqrs/project-activities';
import { ApplicationError } from '../application/errors/application-error';
@Injectable()
export class DiscoveredActivityLogClient implements ActivityLogClient {
  private readonly rpc: ServiceRpcClient;
  constructor(config: ConfigService) {
    this.rpc = new ServiceRpcClient({
      registryUrl:
        config.get<string>('REGISTRY_URL') ?? 'http://localhost:8500',
    });
  }
  async list(input: ActivityFilters): Promise<Page<unknown>> {
    try {
      return await this.rpc.send<ActivityFilters, Page<unknown>>(
        'w-activity-log',
        'activity.list',
        input,
      );
    } catch (error) {
      if (error instanceof ServiceRpcRemoteError) {
        if (error.statusCode === 400) {
          const details =
            error.details &&
            typeof error.details === 'object' &&
            !Array.isArray(error.details)
              ? (error.details as Record<string, unknown>)
              : undefined;
          throw new ApplicationError(
            'VALIDATION_ERROR',
            error.message,
            details,
          );
        }
        if (error.statusCode === 401) {
          throw new ApplicationError('UNAUTHENTICATED', error.message);
        }
        if (error.statusCode === 403) {
          throw new ApplicationError('FORBIDDEN', error.message);
        }
        if (error.statusCode === 404) {
          throw new ApplicationError('NOT_FOUND', error.message);
        }
      }
      throw new ApplicationError(
        'DEPENDENCY_UNAVAILABLE',
        'Activity service unavailable',
      );
    }
  }
  onModuleDestroy() {
    this.rpc.close();
  }
}
