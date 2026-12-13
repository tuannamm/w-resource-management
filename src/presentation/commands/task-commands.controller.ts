import { Controller, Inject } from '@nestjs/common';
import { Ctx, Payload, type RmqContext } from '@nestjs/microservices';
import {
  isValidEventActor,
  RequestContext,
  type EventActor,
} from '@lib-infrastructure/core';
import {
  CommandPattern,
  markDuplicateDelivery,
  NonRetryableError,
} from '@lib-infrastructure/rabbitmq';
import { plainToInstance } from 'class-transformer';
import { getMetadataStorage, validateSync } from 'class-validator';
import { ScanDueSoonTasksHandler } from '../../application/commands/scan-due-soon-tasks.handler';
import type { CommandInboxStore } from '../../application/ports/due-reminder.ports';
import type { Clock } from '../../application/ports/resource.ports';
import { COMMAND_INBOX_STORE, RESOURCE_CLOCK } from '../../bootstrap/tokens';
import { ScanDueSoonTasksData } from './dto/task-commands.dto';

export const SCAN_DUE_SOON_TASKS_COMMAND = 'task.scan_due_soon';
export const SCAN_DUE_SOON_TASKS_VERSION = 1;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

interface ValidatedCommandEnvelope {
  readonly id: string;
  readonly source: string;
  readonly correlationId: string;
  readonly actor: EventActor;
  readonly data: ScanDueSoonTasksData;
}

function validateScanCommandEnvelope(
  raw: unknown,
  consumer: string,
): ValidatedCommandEnvelope {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new NonRetryableError('invalid-data');
  }
  const envelope = raw as Record<string, unknown>;
  if (envelope.version !== SCAN_DUE_SOON_TASKS_VERSION) {
    throw new NonRetryableError('unsupported-version');
  }
  if (
    !isNonEmptyString(envelope.id) ||
    envelope.pattern !== SCAN_DUE_SOON_TASKS_COMMAND ||
    envelope.target !== consumer ||
    typeof envelope.source !== 'string' ||
    typeof envelope.occurredAt !== 'string' ||
    !isNonEmptyString(envelope.correlationId) ||
    (envelope.causationId !== undefined &&
      typeof envelope.causationId !== 'string') ||
    !isValidEventActor(envelope.actor)
  ) {
    throw new NonRetryableError('invalid-data');
  }

  if (
    !envelope.data ||
    typeof envelope.data !== 'object' ||
    Array.isArray(envelope.data)
  ) {
    throw new NonRetryableError('invalid-data');
  }
  const data = plainToInstance(ScanDueSoonTasksData, envelope.data);
  const hasValidators =
    getMetadataStorage().getTargetValidationMetadatas(
      ScanDueSoonTasksData,
      '',
      false,
      false,
    ).length > 0;
  const errors = validateSync(
    data as object,
    hasValidators
      ? {
          whitelist: true,
          forbidNonWhitelisted: false,
          forbidUnknownValues: true,
        }
      : {
          forbidUnknownValues: false,
        },
  );
  if (errors.length > 0) {
    throw new NonRetryableError('invalid-data');
  }

  return {
    id: envelope.id,
    source: envelope.source,
    correlationId: envelope.correlationId,
    actor: { type: envelope.actor.type, id: envelope.actor.id },
    data,
  };
}

@Controller()
export class TaskCommandsController {
  constructor(
    private readonly scanDueSoon: ScanDueSoonTasksHandler,
    @Inject(COMMAND_INBOX_STORE)
    private readonly inbox: CommandInboxStore,
    @Inject(RESOURCE_CLOCK)
    private readonly clock: Clock = { now: () => new Date().toISOString() },
  ) {}

  @CommandPattern(SCAN_DUE_SOON_TASKS_COMMAND)
  async scanDueSoonTasks(
    @Payload() raw: unknown,
    @Ctx() context?: RmqContext,
  ): Promise<void> {
    const consumer = process.env.SERVICE_NAME?.trim() || 'w-resource-management';
    const envelope = validateScanCommandEnvelope(raw, consumer);

    if (await this.inbox.has(consumer, envelope.id)) {
      const message = context?.getMessage?.();
      if (message && typeof message === 'object') {
        markDuplicateDelivery(message);
      }
      return;
    }

    await RequestContext.run(
      {
        requestId: envelope.correlationId,
        causationId: envelope.id,
        actor: envelope.actor,
      },
      async () => {
        await this.scanDueSoon.execute({
          runId: envelope.data.runId,
          scheduledAt: envelope.data.scheduledAt,
          timezone: envelope.data.timezone,
          ...(envelope.data.daysBefore !== undefined
            ? { daysBefore: [...envelope.data.daysBefore] }
            : {}),
        });
      },
    );

    await this.inbox.markProcessed({
      consumer,
      eventId: envelope.id,
      routingKey: SCAN_DUE_SOON_TASKS_COMMAND,
      version: SCAN_DUE_SOON_TASKS_VERSION,
      source: envelope.source,
      processedAt: this.clock.now(),
    });
  }
}
