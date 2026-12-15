import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ServiceRpcClient } from '@org/service-discovery-client';
import {
  ApprovalRequestStatusPort,
  type ApprovalRequestStatus,
} from '../application/time-tracking/ports';

const VALID_STATUSES = new Set<ApprovalRequestStatus>([
  'pending',
  'approved',
  'rejected',
  'changes_requested',
  'withdrawn',
  'not_found',
]);

@Injectable()
export class DiscoveredApprovalStatusClient
  extends ApprovalRequestStatusPort
  implements OnModuleDestroy
{
  private readonly rpc: ServiceRpcClient;

  constructor(config: ConfigService) {
    super();
    this.rpc = new ServiceRpcClient({
      registryUrl:
        config.get<string>('REGISTRY_URL') ?? 'http://localhost:8500',
      rpcTimeoutMs: 5000,
      resolveTimeoutMs: 2000,
    });
  }

  async status(requestId: string): Promise<ApprovalRequestStatus> {
    const result = await this.rpc.send<
      {
        requestId: string;
        user: { sub: string; iss: string; permissions: string[] };
      },
      { status?: unknown }
    >('w-manage-approval', 'approval.requests.status', {
      requestId,
      user: {
        sub: 'system:w-resource-management',
        iss: 'w-resource-management',
        permissions: [],
      },
    });
    if (
      !result ||
      typeof result.status !== 'string' ||
      !VALID_STATUSES.has(result.status as ApprovalRequestStatus)
    ) {
      throw new Error('Invalid response from approval.requests.status');
    }
    return result.status as ApprovalRequestStatus;
  }

  onModuleDestroy(): void {
    this.rpc.close();
  }
}
