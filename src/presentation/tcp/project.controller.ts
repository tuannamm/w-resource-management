import { TypeEmbedInterceptor } from './type-embed.interceptor';
import type { Page } from '@lib-infrastructure/pagination';
import { ListProjectActivitiesHandler } from '../cqrs/project-activities';
import { ListProjectActivitiesInput } from './dto/project-activities.dto';
import { UseInterceptors, Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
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
@UseInterceptors(TypeEmbedInterceptor)
export class ProjectController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly activities: ListProjectActivitiesHandler,
  ) {}
  @MessagePattern('projects.activities.list')
  listActivities(
    @Payload() input: ListProjectActivitiesInput,
    @CurrentActor() actor: GatewayActor,
  ): Promise<Page<unknown>> {
    return this.activities.execute(actor, input);
  }
  @MessagePattern('resource.projects.list')
  listProjects(
    @Payload() input: ListProjectsInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(new ListProjectsQuery(actor, input));
  }
  @MessagePattern('resource.projects.create')
  createProject(
    @Payload() input: CreateProjectInput,
    @CurrentActor() actor: GatewayActor,
    @IdempotencyKey() key: string | undefined,
  ) {
    return this.commands.execute(new CreateProjectCommand(actor, input, key));
  }
  @MessagePattern('resource.projects.get')
  getProject(
    @Payload() input: GetProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(new GetProjectQuery(actor, input.projectId));
  }
  @MessagePattern('resource.projects.update')
  updateProject(
    @Payload() input: UpdateProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { projectId, ...body } = input;
    return this.commands.execute(
      new UpdateProjectCommand(actor, projectId, body),
    );
  }
  @MessagePattern('resource.projects.archive')
  archive(
    @Payload() input: ArchiveProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new ArchiveProjectCommand(actor, input.projectId),
    );
  }
  @MessagePattern('resource.projects.restore')
  restore(
    @Payload() input: RestoreProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new RestoreProjectCommand(actor, input.projectId),
    );
  }
  @MessagePattern('resource.projects.delete')
  deleteProject(
    @Payload() input: DeleteProjectInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new DeleteProjectCommand(actor, input.projectId),
    );
  }
  @MessagePattern('resource.projects.setManager')
  setManager(
    @Payload() input: SetProjectManagerInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new SetProjectManagerCommand(actor, input.projectId, input.userId),
    );
  }
}
