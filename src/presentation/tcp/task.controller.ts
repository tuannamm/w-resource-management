import { TypeEmbedInterceptor } from './type-embed.interceptor';
import { UseInterceptors, Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CurrentActor,
  IdempotencyKey,
} from '@lib-infrastructure/gateway-rpc/worker';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import {
  AssignTaskCommand,
  ChangeTaskStatusCommand,
  CreateTaskCommand,
  DeleteTaskCommand,
  UpdateTaskCommand,
} from '../../application/commands/task.commands';
import {
  GetTaskCustomFieldsBatchQuery,
  GetTaskQuery,
  ListMyTasksQuery,
  ListTasksQuery,
} from '../../application/queries/task.queries';
import {
  ListTasksInput,
  ListMyTasksInput,
  CreateTaskInput,
  GetTaskInput,
  BatchTaskCustomFieldsInput,
  UpdateTaskInput,
  ChangeTaskStatusInput,
  AssignTaskInput,
  DeleteTaskInput,
} from './dto/inputs';
import { ResourceErrorFilter } from './filters/resource-error.filter';
@Controller()
@UseFilters(ResourceErrorFilter)
@UseInterceptors(TypeEmbedInterceptor)
export class TaskController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}
  @MessagePattern('resource.tasks.list')
  listTasks(
    @Payload() input: ListTasksInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { projectId, ...body } = input;
    return this.queries.execute(new ListTasksQuery(actor, projectId, body));
  }
  @MessagePattern('resource.tasks.listMine')
  listMyTasks(
    @Payload() input: ListMyTasksInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(new ListMyTasksQuery(actor, input));
  }
  @MessagePattern('resource.tasks.create')
  createTask(
    @Payload() input: CreateTaskInput,
    @CurrentActor() actor: GatewayActor,
    @IdempotencyKey() key: string | undefined,
  ) {
    const { projectId, ...body } = input;
    return this.commands.execute(
      new CreateTaskCommand(actor, projectId, body, key),
    );
  }
  @MessagePattern('resource.tasks.get')
  getTask(@Payload() input: GetTaskInput, @CurrentActor() actor: GatewayActor) {
    return this.queries.execute(new GetTaskQuery(actor, input.taskId));
  }
  @MessagePattern('resource.tasks.customFields.batch')
  getTaskCustomFieldsBatch(
    @Payload() input: BatchTaskCustomFieldsInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(
      new GetTaskCustomFieldsBatchQuery(actor, input.taskIds),
    );
  }
  @MessagePattern('resource.tasks.update')
  updateTask(
    @Payload() input: UpdateTaskInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { taskId, ...body } = input;
    return this.commands.execute(new UpdateTaskCommand(actor, taskId, body));
  }
  @MessagePattern('resource.tasks.changeStatus')
  status(
    @Payload() input: ChangeTaskStatusInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new ChangeTaskStatusCommand(
        actor,
        input.taskId,
        input.status,
        input.version,
      ),
    );
  }
  @MessagePattern('resource.tasks.assign')
  assign(
    @Payload() input: AssignTaskInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new AssignTaskCommand(actor, input.taskId, input.assigneeId),
    );
  }
  @MessagePattern('resource.tasks.delete')
  deleteTask(
    @Payload() input: DeleteTaskInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(new DeleteTaskCommand(actor, input.taskId));
  }
}
