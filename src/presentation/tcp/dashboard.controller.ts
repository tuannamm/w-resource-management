import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { CurrentActor } from '@lib-infrastructure/gateway-rpc/worker';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import { DashboardSnapshotHandler } from '../../application/dashboard/snapshot';
import { DashboardSnapshotInput } from './dto/dashboard.dto';
import { ResourceErrorFilter } from './filters/resource-error.filter';

@Controller()
@UseFilters(ResourceErrorFilter)
export class DashboardController {
  constructor(private readonly snapshots: DashboardSnapshotHandler) {}

  @MessagePattern('resource.dashboard.snapshot')
  snapshot(
    @Payload() input: DashboardSnapshotInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.snapshots.execute(actor.userId, input);
  }
}
