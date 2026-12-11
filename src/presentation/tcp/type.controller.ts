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
  AddFieldInput,
  CreateTypeInput,
  GetSchemaInput,
  ReorderFieldsInput,
  SetTypeActiveInput,
  UpdateFieldInput,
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

  @MessagePattern('resource.taskTypes.addField')
  addTaskTypeField(
    @Payload() { id, version, ...field }: AddFieldInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.taskTypes.addField(actor, id, version, field);
  }
  @MessagePattern('resource.taskTypes.updateField')
  updateTaskTypeField(
    @Payload() { id, key, version, ...patch }: UpdateFieldInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.taskTypes.updateField(actor, id, key, version, patch);
  }
  @MessagePattern('resource.taskTypes.reorderFields')
  reorderTaskTypeFields(
    @Payload() input: ReorderFieldsInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.taskTypes.reorderFields(
      actor,
      input.id,
      input.version,
      input.keys,
    );
  }
  @MessagePattern('resource.taskTypes.getSchema')
  getTaskTypeSchema(
    @Payload() input: GetSchemaInput,
    @CurrentActor() _actor: GatewayActor,
  ) {
    return this.taskTypes.getSchema(input.id, input.version);
  }
}
