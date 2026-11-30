import { Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  ArchiveProjectCommand,
  CreateProjectCommand,
  DeleteProjectCommand,
  RestoreProjectCommand,
  SetProjectManagerCommand,
  UpdateProjectCommand,
} from '../../application/commands/project.commands';
import {
  GetProjectQuery,
  ListProjectsQuery,
} from '../../application/queries/project.queries';
import type { GatewayRequest } from './contracts/gateway.contracts';
import { actorOf } from './dto/actor.mapper';
import { UserDto } from './dto/member.dto';
import {
  ProjectCreateDto,
  ProjectPatchDto,
  ProjectQueryDto,
} from './dto/project.dto';
import { param, parse } from './dto/validation';
import { ResourceErrorFilter } from './filters/resource-error.filter';
@Controller()
@UseFilters(ResourceErrorFilter)
export class ProjectController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}
  @MessagePattern('resource.projects.list')
  listProjects(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.queries.execute(
      new ListProjectsQuery(
        actorOf(req),
        parse(ProjectQueryDto, req.query ?? {}),
      ),
    );
  }
  @MessagePattern('resource.projects.create')
  createProject(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new CreateProjectCommand(
        actorOf(req),
        parse(ProjectCreateDto, req.body),
        req.meta?.idempotencyKey,
      ),
    );
  }
  @MessagePattern('resource.projects.get')
  getProject(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.queries.execute(
      new GetProjectQuery(actorOf(req), param(req, 'projectId')),
    );
  }
  @MessagePattern('resource.projects.update')
  updateProject(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new UpdateProjectCommand(
        actorOf(req),
        param(req, 'projectId'),
        parse(ProjectPatchDto, req.body),
      ),
    );
  }
  @MessagePattern('resource.projects.archive')
  archive(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new ArchiveProjectCommand(actorOf(req), param(req, 'projectId')),
    );
  }
  @MessagePattern('resource.projects.restore')
  restore(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new RestoreProjectCommand(actorOf(req), param(req, 'projectId')),
    );
  }
  @MessagePattern('resource.projects.delete')
  deleteProject(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new DeleteProjectCommand(actorOf(req), param(req, 'projectId')),
    );
  }
  @MessagePattern('resource.projects.setManager')
  setManager(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new SetProjectManagerCommand(
        actorOf(req),
        param(req, 'projectId'),
        parse(UserDto, req.body).userId,
      ),
    );
  }
}
