import { Controller, Inject, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { CurrentActor } from '@lib-infrastructure/gateway-rpc/worker';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import { TypeCatalogHandler } from '../../application/types/type-catalog.handler';
import {
  PROJECT_TYPE_CATALOG,
  TASK_TYPE_CATALOG,
} from '../../bootstrap/tokens';
import {
  CreateTypeInput,
  SetTypeActiveInput,
  UpdateTypeInput,
} from './dto/type.dto';
import { ResourceErrorFilter } from './filters/resource-error.filter';

@Controller()
@UseFilters(ResourceErrorFilter)
export class TypeController {
  constructor(
    @Inject(PROJECT_TYPE_CATALOG)
    private readonly projectTypes: TypeCatalogHandler,
    @Inject(TASK_TYPE_CATALOG)
    private readonly taskTypes: TypeCatalogHandler,
  ) {}

  @MessagePattern('resource.projectTypes.list')
  listProjectTypes(
    @CurrentActor() _actor: GatewayActor,
  ) {
    return this.projectTypes.list();
  }
  @MessagePattern('resource.projectTypes.create')
  createProjectType(
    @Payload() input: CreateTypeInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.projectTypes.create(actor, input);
  }
  @MessagePattern('resource.projectTypes.update')
  updateProjectType(
    @Payload() { id, ...patch }: UpdateTypeInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.projectTypes.update(actor, id, patch);
  }
  @MessagePattern('resource.projectTypes.activate')
  activateProjectType(
    @Payload() input: SetTypeActiveInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.projectTypes.setActive(actor, input.id, true, input.version);
  }
  @MessagePattern('resource.projectTypes.deactivate')
  deactivateProjectType(
    @Payload() input: SetTypeActiveInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.projectTypes.setActive(actor, input.id, false, input.version);
  }

  @MessagePattern('resource.taskTypes.list')
  listTaskTypes(
    @CurrentActor() _actor: GatewayActor,
  ) {
    return this.taskTypes.list();
  }
  @MessagePattern('resource.taskTypes.create')
  createTaskType(
    @Payload() input: CreateTypeInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.taskTypes.create(actor, input);
  }
  @MessagePattern('resource.taskTypes.update')
  updateTaskType(
    @Payload() { id, ...patch }: UpdateTypeInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.taskTypes.update(actor, id, patch);
  }
  @MessagePattern('resource.taskTypes.activate')
  activateTaskType(
    @Payload() input: SetTypeActiveInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.taskTypes.setActive(actor, input.id, true, input.version);
  }
  @MessagePattern('resource.taskTypes.deactivate')
  deactivateTaskType(
    @Payload() input: SetTypeActiveInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.taskTypes.setActive(actor, input.id, false, input.version);
  }
}
