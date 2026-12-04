import { Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CurrentActor,
  IdempotencyKey,
} from '@lib-infrastructure/gateway-rpc/worker';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
  ApproveTimesheetCommand,
  RejectTimesheetCommand,
  ReopenTimesheetCommand,
} from '../../../application/time-tracking/time-tracking.commands';
import {
  ListMyTimeEntriesQuery,
  ListProjectTimeEntriesQuery,
  GetMyTimesheetQuery,
  GetTimesheetQuery,
  ListTimesheetsQuery,
} from '../../../application/time-tracking/time-tracking.queries';
import {
  CreateTimeEntryInput,
  UpdateTimeEntryInput,
  DeleteTimeEntryInput,
  ListMyTimeEntriesInput,
  ListProjectTimeEntriesInput,
  GetMyTimesheetInput,
  SubmitTimesheetInput,
  ListTimesheetsInput,
  GetTimesheetInput,
  ApproveTimesheetInput,
  RejectTimesheetInput,
  ReopenTimesheetInput,
} from '../dto/inputs';
import { ResourceErrorFilter } from '../filters/resource-error.filter';
@Controller()
@UseFilters(ResourceErrorFilter)
export class TimeTrackingController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}
  @MessagePattern('resource.timeEntries.create')
  create(
    @Payload() input: CreateTimeEntryInput,
    @CurrentActor() actor: GatewayActor,
    @IdempotencyKey() key: string | undefined,
  ) {
    return this.commands.execute(new CreateTimeEntryCommand(actor, input, key));
  }
  @MessagePattern('resource.timeEntries.update')
  update(
    @Payload() input: UpdateTimeEntryInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { entryId, ...body } = input;
    return this.commands.execute(
      new UpdateTimeEntryCommand(actor, entryId, body),
    );
  }
  @MessagePattern('resource.timeEntries.delete')
  delete(
    @Payload() input: DeleteTimeEntryInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new DeleteTimeEntryCommand(actor, input.entryId),
    );
  }
  @MessagePattern('resource.timeEntries.listMine')
  listMine(
    @Payload() input: ListMyTimeEntriesInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { from, to, ...page } = input;
    return this.queries.execute(
      new ListMyTimeEntriesQuery(actor, from, to, page),
    );
  }
  @MessagePattern('resource.timeEntries.listByProject')
  listByProject(
    @Payload() input: ListProjectTimeEntriesInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { projectId, from, to, userId, ...page } = input;
    return this.queries.execute(
      new ListProjectTimeEntriesQuery(actor, projectId, from, to, userId, page),
    );
  }
  @MessagePattern('resource.timesheets.getMine')
  getMine(
    @Payload() input: GetMyTimesheetInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(
      new GetMyTimesheetQuery(actor, input.weekStart),
    );
  }
  @MessagePattern('resource.timesheets.submit')
  submit(
    @Payload() input: SubmitTimesheetInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new SubmitTimesheetCommand(actor, input.weekStart),
    );
  }
  @MessagePattern('resource.timesheets.list')
  list(
    @Payload() input: ListTimesheetsInput,
    @CurrentActor() _actor: GatewayActor,
  ) {
    return this.queries.execute(new ListTimesheetsQuery(input));
  }
  @MessagePattern('resource.timesheets.get')
  get(
    @Payload() input: GetTimesheetInput,
    @CurrentActor() _actor: GatewayActor,
  ) {
    return this.queries.execute(new GetTimesheetQuery(input.timesheetId));
  }
  @MessagePattern('resource.timesheets.approve')
  approve(
    @Payload() input: ApproveTimesheetInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new ApproveTimesheetCommand(actor, input.timesheetId, input.note),
    );
  }
  @MessagePattern('resource.timesheets.reject')
  reject(
    @Payload() input: RejectTimesheetInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new RejectTimesheetCommand(actor, input.timesheetId, input.note),
    );
  }
  @MessagePattern('resource.timesheets.reopen')
  reopen(
    @Payload() input: ReopenTimesheetInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new ReopenTimesheetCommand(actor, input.timesheetId),
    );
  }
}
