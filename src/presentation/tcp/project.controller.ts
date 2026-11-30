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
import {
  ListProjectsInput,
  CreateProjectInput,
  GetProjectInput,
  UpdateProjectInput,
  ArchiveProjectInput,
  RestoreProjectInput,
  DeleteProjectInput,
  SetProjectManagerInput,
} from './dto/inputs';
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
    @GatewayInput(ListProjectsInput) input: ListProjectsInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(new ListProjectsQuery(actor, input));
  }
  @MessagePattern('resource.projects.create')
  createProject(
    @GatewayInput(CreateProjectInput) input: CreateProjectInput,
    @CurrentActor() actor: GatewayActor,
    @IdempotencyKey() key: string | undefined,
  ) {
    return this.commands.execute(new CreateProjectCommand(actor, input, key));
  }
  @MessagePattern('resource.projects.get')
  getProject(
    @GatewayInput(GetProjectInput) input: GetProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(new GetProjectQuery(actor, input.projectId));
  }
  @MessagePattern('resource.projects.update')
  updateProject(
    @GatewayInput(UpdateProjectInput) input: UpdateProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { projectId, ...body } = input;
    return this.commands.execute(
      new UpdateProjectCommand(actor, projectId, body),
    );
  }
  @MessagePattern('resource.projects.archive')
  archive(
    @GatewayInput(ArchiveProjectInput) input: ArchiveProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new ArchiveProjectCommand(actor, input.projectId),
    );
  }
  @MessagePattern('resource.projects.restore')
  restore(
    @GatewayInput(RestoreProjectInput) input: RestoreProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new RestoreProjectCommand(actor, input.projectId),
    );
  }
  @MessagePattern('resource.projects.delete')
  deleteProject(
    @GatewayInput(DeleteProjectInput) input: DeleteProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new DeleteProjectCommand(actor, input.projectId),
    );
  }
  @MessagePattern('resource.projects.setManager')
  setManager(
    @GatewayInput(SetProjectManagerInput) input: SetProjectManagerInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new SetProjectManagerCommand(actor, input.projectId, input.userId),
    );
  }
}
