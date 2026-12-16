import { Controller, Inject, UseFilters } from '@nestjs/common';
import { CommandBus, EventBus } from '@nestjs/cqrs';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { RequestContext } from '@lib-infrastructure/core';
import { ConsumedCommand, type ConsumedCommandEnvelope } from '@lib-infrastructure/events';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import { CurrentActor } from '@lib-infrastructure/gateway-rpc/worker';
import { NonRetryableError } from '@lib-infrastructure/rabbitmq';
import { Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsBoolean, IsISO8601, IsString, IsUUID, Matches, ValidateIf, ValidateNested } from 'class-validator';
import type { Clock } from '../../application/ports/resource.ports';
import { RESOURCE_CLOCK } from '../../bootstrap/tokens';
import { SetProjectManagerCommand } from '../../application/commands/project.commands';
import { ReassignUserTasksHandler } from '../../application/commands/reassign-user-tasks.handler';
import { ResourceCommandReader } from '../../application/ports/resource-command-reader.port';
import { ResourceCommandReceipts } from '../../application/ports/resource-command-receipts.port';
import { DomainError } from '../../domain/errors/domain-error';
import { ChangeProjectManagerResultEvent, ReassignUserTasksResultEvent, RestoreTaskAssigneesResultEvent, TaskAssignmentData } from '../../infrastructure/events/resource-command-result.events';
import { ResourceErrorFilter } from '../tcp/filters/resource-error.filter';

export class ExpiringResourceCommandData {
  @ValidateIf((_object, value) => value !== undefined)
  @IsISO8601({ strict: true })
  expiresAt?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString() @Matches(/\S/)
  operationKey?: string;
}

export class ChangeProjectManagerData extends ExpiringResourceCommandData {
  @IsUUID('4') projectId!: string;
  @IsUUID('4') newManagerId!: string;
  @IsUUID('4') expectedCurrentManagerId!: string;
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean() allowInactiveManager?: boolean;
}
export class ResourceUserData extends ExpiringResourceCommandData {
  @IsUUID('4') userId!: string;
}
export class RestoreTaskAssigneesData extends ExpiringResourceCommandData {
  @IsArray() @ArrayUnique((assignment: TaskAssignmentData) => assignment?.taskId)
  @ValidateNested({ each: true }) @Type(() => TaskAssignmentData)
  assignments!: TaskAssignmentData[];
}

@Controller()
export class ResourceCommandsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly events: EventBus,
    private readonly reassign: ReassignUserTasksHandler,
    private readonly reader: ResourceCommandReader,
    private readonly receipts: ResourceCommandReceipts,
    @Inject(RESOURCE_CLOCK)
    private readonly clock: Clock = { now: () => new Date().toISOString() },
  ) {}

  @ConsumedCommand({ pattern: 'resource.change_project_manager', version: 1, data: ChangeProjectManagerData })
  async changeManager(@Payload() command: ConsumedCommandEnvelope<ChangeProjectManagerData>) {
    const data = command.data;
    const result = await this.operationResult(command, { projectId: data.projectId }, async () => {
      if (!data.allowInactiveManager) await this.reader.requireActiveUser(data.newManagerId);
      const changed = await this.commands.execute(new SetProjectManagerCommand(
        this.actor(command), data.projectId, data.newManagerId, data.expectedCurrentManagerId,
      ));
      return { alreadyDone: changed.alreadyDone, previousManagerId: changed.previousManagerId };
    });
    await RequestContext.run(this.resultContext(command), async () => {
      await this.events.publish(new ChangeProjectManagerResultEvent(result));
    });
  }

  @ConsumedCommand({ pattern: 'resource.reassign_user_tasks_to_managers', version: 1, data: ResourceUserData })
  async reassignTasks(@Payload() command: ConsumedCommandEnvelope<ResourceUserData>) {
    const result = await this.operationResult(command, { userId: command.data.userId }, () => this.reassign.execute(command.data.userId));
    await RequestContext.run(this.resultContext(command), async () => {
      await this.events.publish(new ReassignUserTasksResultEvent(result));
    });
  }

  @ConsumedCommand({ pattern: 'resource.restore_task_assignees', version: 1, data: RestoreTaskAssigneesData })
  async restoreTaskAssignees(@Payload() command: ConsumedCommandEnvelope<RestoreTaskAssigneesData>) {
    const result = await this.operationResult(command, {}, () => this.reassign.restore(command.data.assignments));
    await RequestContext.run(this.resultContext(command), async () => {
      await this.events.publish(new RestoreTaskAssigneesResultEvent(result));
    });
  }

  @MessagePattern('resource.users.managedProjects')
  @UseFilters(ResourceErrorFilter)
  managedProjects(
    @Payload() data: ResourceUserData,
    @CurrentActor() actor: GatewayActor,
  ) {
    if (!actor.permissions.has('workflows:manage'))
      throw new DomainError(
        'FORBIDDEN',
        'Workflow management permission required',
      );
    return this.reader.managedProjects(data.userId);
  }

  private async operationResult(
    command: ConsumedCommandEnvelope<ExpiringResourceCommandData>,
    payload: Record<string, unknown>,
    action: () => Promise<any>,
  ): Promise<any> {
    const operationKey = command.data.operationKey;
    const receipt = operationKey ? await this.receipts.find(operationKey) : null;
    if (receipt) {
      if (receipt.command !== command.pattern) throw new NonRetryableError('operation-key-conflict');
      return receipt.resultPayload;
    }
    const result = await this.businessResult(async () => {
      this.requireUnexpired(command.data.expiresAt);
      return action();
    });
    const resultPayload = { ...payload, ...result };
    if (operationKey)
      await this.receipts.create({ operationKey, command: command.pattern, resultPayload, createdAt: this.clock.now() });
    return resultPayload;
  }

  private requireUnexpired(expiresAt?: string) {
    if (expiresAt !== undefined && Date.parse(this.clock.now()) > Date.parse(expiresAt))
      throw new DomainError('EXPIRED', 'Command has expired');
  }

  private actor(command: ConsumedCommandEnvelope<unknown>) {
    return { userId: command.actor.id, permissions: new Set(['projects:manage-all']) };
  }
  private resultContext(command: ConsumedCommandEnvelope<unknown>) {
    return { ...RequestContext.current(), requestId: command.correlationId, causationId: command.causationId };
  }
  private async businessResult(action: () => Promise<any>) {
    try { return { ...(await action()), ok: true }; }
    catch (error) {
      // Concurrency failures must abort the transaction and follow the retry path.
      if (!(error instanceof DomainError) || error.code === 'CONCURRENT_UPDATE') throw error;
      return { ok: false, error: { code: error.code, message: error.message } };
    }
  }
}
