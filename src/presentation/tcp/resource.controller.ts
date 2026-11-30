import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { NoInput } from '@lib-infrastructure/gateway-rpc/worker';
import { ResourceErrorFilter } from './filters/resource-error.filter';

@Controller()
@UseFilters(ResourceErrorFilter)
export class ResourceController {
  @MessagePattern('resource.ping')
  @NoInput()
  ping() {
    return { service: 'w-resource-management', ok: true };
  }
}
