import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { ResourceErrorFilter } from './filters/resource-error.filter';

@Controller()
@UseFilters(ResourceErrorFilter)
export class ResourceController {
  @MessagePattern('resource.ping')
  ping() {
    return { service: 'w-resource-management', ok: true };
  }
}
