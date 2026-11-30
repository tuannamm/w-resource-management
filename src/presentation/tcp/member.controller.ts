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
  AddProjectMemberCommand,
  RemoveProjectMemberCommand,
} from '../../application/commands/member.commands';
import { ListMembersQuery } from '../../application/queries/member.queries';
import {
  ListMembersInput,
  AddMemberInput,
  RemoveMemberInput,
} from './dto/inputs';
import { ResourceErrorFilter } from './filters/resource-error.filter';
@Controller()
@UseFilters(ResourceErrorFilter)
export class MemberController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}
  @MessagePattern('resource.projects.members.list')
  listMembers(
    @GatewayInput(ListMembersInput) input: ListMembersInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(new ListMembersQuery(actor, input.projectId));
  }
  @MessagePattern('resource.projects.members.add')
  addMember(
    @GatewayInput(AddMemberInput) input: AddMemberInput,
    @CurrentActor() actor: GatewayActor,
    @IdempotencyKey() key: string | undefined,
  ) {
    return this.commands.execute(
      new AddProjectMemberCommand(actor, input.projectId, input.userId, key),
    );
  }
  @MessagePattern('resource.projects.members.remove')
  removeMember(
    @GatewayInput(RemoveMemberInput) input: RemoveMemberInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new RemoveProjectMemberCommand(
        actor,
        input.projectId,
        input.userId,
        input.reassignTo,
      ),
    );
  }
}
