import { Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  AddProjectMemberCommand,
  RemoveProjectMemberCommand,
} from '../../application/commands/member.commands';
import { ListMembersQuery } from '../../application/queries/member.queries';
import type { GatewayRequest } from './contracts/gateway.contracts';
import { actorOf } from './dto/actor.mapper';
import { RemoveMemberDto, UserDto } from './dto/member.dto';
import { param, parse } from './dto/validation';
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
    @Payload()
    req: GatewayRequest,
  ) {
    return this.queries.execute(
      new ListMembersQuery(actorOf(req), param(req, 'projectId')),
    );
  }
  @MessagePattern('resource.projects.members.add')
  addMember(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new AddProjectMemberCommand(
        actorOf(req),
        param(req, 'projectId'),
        parse(UserDto, req.body).userId,
        req.meta?.idempotencyKey,
      ),
    );
  }
  @MessagePattern('resource.projects.members.remove')
  removeMember(
    @Payload()
    req: GatewayRequest,
  ) {
    return this.commands.execute(
      new RemoveProjectMemberCommand(
        actorOf(req),
        param(req, 'projectId'),
        param(req, 'userId'),
        parse(RemoveMemberDto, req.body ?? {}).reassignTo,
      ),
    );
  }
}
