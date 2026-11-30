import { Controller, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import type { GatewayRequest } from '../contracts/gateway.contracts';
import { actorOf } from '../dto/actor.mapper';
import { ResourceErrorFilter } from '../filters/resource-error.filter';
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
  dto,
  expectNoBody,
  CreateTimeEntryDto,
  UpdateTimeEntryDto,
  EntryIdDto,
  EntryRangeDto,
  ProjectIdDto,
  ProjectEntryRangeDto,
  WeekStartDto,
  ListTimesheetsDto,
  TimesheetIdDto,
  ReviewDto,
  RejectDto,
} from './dto';
@Controller()
@UseFilters(ResourceErrorFilter)
export class TimeTrackingController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}
  @MessagePattern('resource.timeEntries.create')
  async create(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const body = await dto(CreateTimeEntryDto, req.body);
    return this.commands.execute(
      new CreateTimeEntryCommand(actor, body, req.meta.idempotencyKey),
    );
  }
  @MessagePattern('resource.timeEntries.update')
  async update(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { entryId } = await dto(EntryIdDto, req.params);
    const body = await dto(UpdateTimeEntryDto, req.body);
    return this.commands.execute(
      new UpdateTimeEntryCommand(actor, entryId, body),
    );
  }
  @MessagePattern('resource.timeEntries.delete')
  async delete(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { entryId } = await dto(EntryIdDto, req.params);
    return this.commands.execute(new DeleteTimeEntryCommand(actor, entryId));
  }
  @MessagePattern('resource.timeEntries.listMine')
  async listMine(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { from, to } = await dto(EntryRangeDto, req.query);
    return this.queries.execute(new ListMyTimeEntriesQuery(actor, from, to));
  }
  @MessagePattern('resource.timeEntries.listByProject')
  async listByProject(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { projectId } = await dto(ProjectIdDto, req.params);
    const { from, to, userId } = await dto(ProjectEntryRangeDto, req.query);
    return this.queries.execute(
      new ListProjectTimeEntriesQuery(actor, projectId, from, to, userId),
    );
  }
  @MessagePattern('resource.timesheets.getMine')
  async getMine(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { weekStart } = await dto(WeekStartDto, req.params);
    return this.queries.execute(new GetMyTimesheetQuery(actor, weekStart));
  }
  @MessagePattern('resource.timesheets.submit')
  async submit(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { weekStart } = await dto(WeekStartDto, req.params);
    expectNoBody(req.body);
    return this.commands.execute(new SubmitTimesheetCommand(actor, weekStart));
  }
  @MessagePattern('resource.timesheets.list')
  async list(@Payload() req: GatewayRequest) {
    actorOf(req);
    const filter = await dto(ListTimesheetsDto, req.query);
    return this.queries.execute(new ListTimesheetsQuery(filter));
  }
  @MessagePattern('resource.timesheets.get')
  async get(@Payload() req: GatewayRequest) {
    actorOf(req);
    const { timesheetId } = await dto(TimesheetIdDto, req.params);
    return this.queries.execute(new GetTimesheetQuery(timesheetId));
  }
  @MessagePattern('resource.timesheets.approve')
  async approve(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { timesheetId } = await dto(TimesheetIdDto, req.params);
    const body = await dto(ReviewDto, req.body ?? {});
    return this.commands.execute(
      new ApproveTimesheetCommand(actor, timesheetId, body.note),
    );
  }
  @MessagePattern('resource.timesheets.reject')
  async reject(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { timesheetId } = await dto(TimesheetIdDto, req.params);
    const body = await dto(RejectDto, req.body ?? {});
    return this.commands.execute(
      new RejectTimesheetCommand(actor, timesheetId, body.note),
    );
  }
  @MessagePattern('resource.timesheets.reopen')
  async reopen(@Payload() req: GatewayRequest) {
    const actor = actorOf(req);
    const { timesheetId } = await dto(TimesheetIdDto, req.params);
    expectNoBody(req.body);
    return this.commands.execute(
      new ReopenTimesheetCommand(actor, timesheetId),
    );
  }
}
