import { Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern, Payload } from '@nestjs/microservices';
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
import type { GatewayRequest } from './contracts/gateway.contracts';
import { actorOf } from './dto/actor.mapper';
import {
  AssigneeDto,
  MyTaskQueryDto,
  TaskCreateDto,
  TaskPatchDto,
  TaskQueryDto,
  TaskStatusDto,
} from './dto/task.dto';
import { param, parse } from './dto/validation';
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
    @Payload()
    req: GatewayRequest,
  ) {
    return this.queries.execute(
      new ListTasksQuery(
        actorOf(req),
        param(req, 'projectId'),
        parse(TaskQueryDto, req.query ?? {}),
      ),
    );
  }
  @MessagePattern('resource.tasks.listMine')
  listMyTasks(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.queries.execute(
      new ListMyTasksQuery(
        actorOf(req),
        parse(MyTaskQueryDto, req.query ?? {}),
      ),
    );
  }
  @MessagePattern('resource.tasks.create')
  createTask(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new CreateTaskCommand(
        actorOf(req),
        param(req, 'projectId'),
        parse(TaskCreateDto, req.body),
        req.meta?.idempotencyKey,
      ),
    );
  }
  @MessagePattern('resource.tasks.get')
  getTask(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.queries.execute(
      new GetTaskQuery(actorOf(req), param(req, 'taskId')),
    );
  }
  @MessagePattern('resource.tasks.update')
  updateTask(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new UpdateTaskCommand(
        actorOf(req),
        param(req, 'taskId'),
        parse(TaskPatchDto, req.body),
      ),
    );
  }
  @MessagePattern('resource.tasks.changeStatus')
  status(
    @Payload()
    req: GatewayRequest,
  ) {
    const body = parse(TaskStatusDto, req.body);
    return this.commands.execute(
      new ChangeTaskStatusCommand(
        actorOf(req),
        param(req, 'taskId'),
        body.status,
        body.version,
      ),
    );
  }
  @MessagePattern('resource.tasks.assign')
  assign(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new AssignTaskCommand(
        actorOf(req),
        param(req, 'taskId'),
        parse(AssigneeDto, req.body).assigneeId,
      ),
    );
  }
  @MessagePattern('resource.tasks.delete')
  deleteTask(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new DeleteTaskCommand(actorOf(req), param(req, 'taskId')),
    );
  }
}
