import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ServiceRpcClient } from '@org/service-discovery-client';
import { ApplicationError } from '../application/errors/application-error';
import type { AuthorizationCheckerPort } from '../application/ports/authorization.ports';

export const RESOURCE_SYSTEM_ACTOR = {
  sub: 'system:w-resource-management',
  iss: 'w-resource-management',
  permissions: [] as string[],
} as const;

@Injectable()
export class DiscoveredAuthorizationChecker
  implements AuthorizationCheckerPort, OnModuleDestroy
{
  private readonly rpc: ServiceRpcClient;

  constructor(config: ConfigService) {
    this.rpc = new ServiceRpcClient({
      registryUrl:
        config.get<string>('REGISTRY_URL') ?? 'http://localhost:8500',
      rpcTimeoutMs: 5000,
      resolveTimeoutMs: 2000,
    });
  }

  async hasPermission(userId: string, permission: string): Promise<boolean> {
    try {
      const result = await this.rpc.send<
        {
          userId: string;
          permission: string;
          user: typeof RESOURCE_SYSTEM_ACTOR;
        },
        { allowed?: unknown }
      >('w-authorization', 'authorization.users.hasPermission', {
        userId,
        permission,
        user: RESOURCE_SYSTEM_ACTOR,
      });
      if (!result || typeof result.allowed !== 'boolean') {
        throw new Error('Invalid response from authorization.users.hasPermission');
      }
      return result.allowed;
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError(
        'DEPENDENCY_UNAVAILABLE',
        'Authorization service unavailable',
      );
    }
  }

  onModuleDestroy(): void {
    this.rpc.close();
  }
}
