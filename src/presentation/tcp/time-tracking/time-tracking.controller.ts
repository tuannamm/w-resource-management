import { Controller, UseFilters } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApplicationError } from '../../../application/errors/application-error';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { MessagePattern, Payload } from '@nestjs/microservices';
import {
  CurrentActor,
  IdempotencyKey,
  RequestId,
} from '@lib-infrastructure/gateway-rpc/worker';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import {
  CreateTimeEntryCommand,
  UpdateTimeEntryCommand,
  DeleteTimeEntryCommand,
  SubmitTimesheetCommand,
  ReviewAddEntryCommand,
  ReviewUpdateEntryCommand,
  ReviewDeleteEntryCommand,
  ReserveBudgetCommand,
} from '../../../application/time-tracking/time-tracking.commands';
import {
  ListMyTimeEntriesQuery,
  ListProjectTimeEntriesQuery,
  GetProjectWeekQuery,
  GetTimesheetQuery,
  GetBudgetImpactQuery,
  ListProjectTimesheetsQuery,
} from '../../../application/time-tracking/time-tracking.queries';
import {
  CreateTimeEntryInput,
  UpdateTimeEntryInput,
  DeleteTimeEntryInput,
  ListMyTimeEntriesInput,
  ListProjectTimeEntriesInput,
  GetProjectWeekInput,
  SubmitTimesheetInput,
  ListProjectTimesheetsInput,
  GetTimesheetInput,
  GetBudgetImpactInput,
  ReviewAddEntryInput,
  ReviewUpdateEntryInput,
  ReviewDeleteEntryInput,
  ReserveBudgetInput,
} from '../dto/inputs';
import { ResourceErrorFilter } from '../filters/resource-error.filter';
export const DEFAULT_BUDGET_CHECK_CALLER = 'system:w-manage-approval';
@Controller()
@UseFilters(ResourceErrorFilter)
export class TimeTrackingController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
    private readonly config: ConfigService,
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
  @MessagePattern('resource.timesheets.getWeek')
  getWeek(
    @Payload() input: GetProjectWeekInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(
      new GetProjectWeekQuery(actor, input.projectId, input.weekStart),
    );
  }
  @MessagePattern('resource.timesheets.submit')
  submit(
    @Payload() input: SubmitTimesheetInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new SubmitTimesheetCommand(
        actor,
        input.projectId,
        input.weekStart,
        input.includeApproved,
      ),
    );
  }
  @MessagePattern('resource.timesheets.listByProject')
  listTimesheets(
    @Payload() input: ListProjectTimesheetsInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { projectId, status, weekStart, ...page } = input;
    return this.queries.execute(
      new ListProjectTimesheetsQuery(actor, {
        projectId,
        ...(status ? { status } : {}),
        ...(weekStart ? { weekStart } : {}),
        ...page,
      }),
    );
  }
  @MessagePattern('resource.timesheets.get')
  get(
    @Payload() input: GetTimesheetInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(
      new GetTimesheetQuery(actor, input.timesheetId),
    );
  }
  @MessagePattern('resource.timesheets.budgetImpact')
  budgetImpact(
    @Payload() input: GetBudgetImpactInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.queries.execute(
      new GetBudgetImpactQuery(actor, input.timesheetId),
    );
  }
  @MessagePattern('resource.timesheets.entries.add')
  reviewAdd(
    @Payload() input: ReviewAddEntryInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { timesheetId, ...body } = input;
    return this.commands.execute(
      new ReviewAddEntryCommand(actor, timesheetId, body),
    );
  }
  @MessagePattern('resource.timesheets.entries.update')
  reviewUpdate(
    @Payload() input: ReviewUpdateEntryInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    const { timesheetId, entryId, ...body } = input;
    return this.commands.execute(
      new ReviewUpdateEntryCommand(actor, timesheetId, entryId, body),
    );
  }
  @MessagePattern('resource.timesheets.entries.delete')
  reviewDelete(
    @Payload() input: ReviewDeleteEntryInput,
    @CurrentActor() actor: GatewayActor,
  ) {
    return this.commands.execute(
      new ReviewDeleteEntryCommand(actor, input.timesheetId, input.entryId),
    );
  }
  /**
   * Internal pre-approval check, called by w-manage-approval with a system
   * actor. There is no gateway route; end-user actors are refused.
   */
  @MessagePattern('resource.timesheets.reserveBudget')
  reserveBudget(
    @Payload() input: ReserveBudgetInput,
    @CurrentActor() actor: GatewayActor,
    @RequestId() requestId: string | undefined,
  ) {
    const caller =
      this.config.get<string>('BUDGET_CHECK_CALLER_SUB')?.trim() ||
      DEFAULT_BUDGET_CHECK_CALLER;
    if (actor.userId !== caller)
      throw new ApplicationError('FORBIDDEN', 'Caller is not allowed');
    if (!requestId?.trim() || requestId.length > 200)
      throw new ApplicationError('VALIDATION_ERROR', 'requestId is required');
    return this.commands.execute(
      new ReserveBudgetCommand(requestId, input.subject.id, input.deciderId),
    );
  }
}
