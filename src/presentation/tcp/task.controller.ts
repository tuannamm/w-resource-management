import { Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern } from '@nestjs/microservices';
import {
  GatewayInput,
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
  GetTaskQuery,
  ListMyTasksQuery,
  ListTasksQuery,
} from '../../application/queries/task.queries';
import {
  ListTasksInput,
  ListMyTasksInput,
  CreateTaskInput,
  GetTaskInput,
  UpdateTaskInput,
  ChangeTaskStatusInput,
  AssignTaskInput,
  DeleteTaskInput,
} from './dto/inputs';
import { ResourceErrorFilter } from './filters/resource-error.filter';
@Controller()
@UseFilters(ResourceErrorFilter)
export class TaskController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}
  @MessagePattern('resource.tasks.list')
  listTasks(
    @GatewayInput(ListTasksInput) input: ListTasksInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { projectId, ...body } = input;
    return this.queries.execute(new ListTasksQuery(actor, projectId, body));
  }
  @MessagePattern('resource.tasks.listMine')
  listMyTasks(
    @GatewayInput(ListMyTasksInput) input: ListMyTasksInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(new ListMyTasksQuery(actor, input));
  }
  @MessagePattern('resource.tasks.create')
  createTask(
    @GatewayInput(CreateTaskInput) input: CreateTaskInput,
    @CurrentActor() actor: GatewayActor,
    @IdempotencyKey() key: string | undefined,
  ) {
    const { projectId, ...body } = input;
    return this.commands.execute(
      new CreateTaskCommand(actor, projectId, body, key),
    );
  }
  @MessagePattern('resource.tasks.get')
  getTask(
    @GatewayInput(GetTaskInput) input: GetTaskInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(new GetTaskQuery(actor, input.taskId));
  }
  @MessagePattern('resource.tasks.update')
  updateTask(
    @GatewayInput(UpdateTaskInput) input: UpdateTaskInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { taskId, ...body } = input;
    return this.commands.execute(new UpdateTaskCommand(actor, taskId, body));
  }
  @MessagePattern('resource.tasks.changeStatus')
  status(
    @GatewayInput(ChangeTaskStatusInput) input: ChangeTaskStatusInput,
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
    @GatewayInput(AssignTaskInput) input: AssignTaskInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new AssignTaskCommand(actor, input.taskId, input.assigneeId),
    );
  }
  @MessagePattern('resource.tasks.delete')
  deleteTask(
    @GatewayInput(DeleteTaskInput) input: DeleteTaskInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(new DeleteTaskCommand(actor, input.taskId));
  }
}
