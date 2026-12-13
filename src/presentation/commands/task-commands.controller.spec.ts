import 'reflect-metadata';
import { RequestContext } from '@lib-infrastructure/core';
import type { ConsumedCommandEnvelope } from '@lib-infrastructure/events';
import {
  COMMAND_EXTRA,
  CONSUMED_COMMAND_EXTRA,
  getCommandPatternDecoratorCount,
  NonRetryableError,
} from '@lib-infrastructure/rabbitmq';
import type { RmqContext } from '@nestjs/microservices';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { ScanDueSoonTasksHandler } from '../../application/commands/scan-due-soon-tasks.handler';
import type { CommandInboxStore } from '../../application/ports/due-reminder.ports';
import { ScanDueSoonTasksData } from './dto/task-commands.dto';
import {
  SCAN_DUE_SOON_TASKS_COMMAND,
  TaskCommandsController,
} from './task-commands.controller';

describe('TaskCommandsController', () => {
  const originalServiceName = process.env.SERVICE_NAME;

  beforeEach(() => {
    process.env.SERVICE_NAME = 'w-resource-management';
  });

  afterAll(() => {
    if (originalServiceName === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = originalServiceName;
  });

  function makeEnvelope(
    overrides: Partial<ConsumedCommandEnvelope<Record<string, unknown>>> = {},
  ): ConsumedCommandEnvelope<Record<string, unknown>> {
    return {
      id: '11111111-1111-4111-8111-111111111111',
      pattern: SCAN_DUE_SOON_TASKS_COMMAND,
      version: 1,
      source: 'w-job-scheduler',
      target: 'w-resource-management',
      occurredAt: '2026-12-15T01:00:00.000Z',
      correlationId: 'task-due-soon:2026-12-15T01:00:00.000Z',
      actor: { type: 'system', id: 'w-job-scheduler' },
      data: {
        runId: 'task-due-soon:2026-12-15T01:00:00.000Z',
        scheduledAt: '2026-12-15T01:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3, 2, 1],
      },
      ...overrides,
    };
  }

  function makeController(opts?: {
    has?: boolean;
    executeImpl?: () => Promise<unknown>;
  }) {
    let capturedContext: ReturnType<typeof RequestContext.current>;
    const execute = jest.fn(async () => {
      capturedContext = RequestContext.current();
      if (opts?.executeImpl) return opts.executeImpl();
      return {
        scanned: 1,
        reminded: 1,
        skippedDuplicates: 0,
        batches: 1,
      };
    });
    const inbox: jest.Mocked<CommandInboxStore> = {
      has: jest.fn().mockResolvedValue(opts?.has ?? false),
      markProcessed: jest.fn().mockResolvedValue(undefined),
    };
    const clock = { now: () => '2026-12-15T01:00:05.000Z' };
    const controller = new TaskCommandsController(
      { execute } as unknown as ScanDueSoonTasksHandler,
      inbox,
      clock,
    );
    return {
      controller,
      execute,
      inbox,
      getCapturedContext: () => capturedContext,
    };
  }

  it('declares @CommandPattern without @ConsumedCommand and executes outside an outer tx with post-completion inbox', async () => {
    const handler = TaskCommandsController.prototype.scanDueSoonTasks;
    expect(getCommandPatternDecoratorCount(handler)).toBe(1);
    expect(Reflect.getMetadata('microservices:pattern', handler)).toEqual([
      SCAN_DUE_SOON_TASKS_COMMAND,
    ]);
    const extras = Reflect.getMetadata('microservices:pattern_extras', handler);
    expect(extras).toMatchObject({ [COMMAND_EXTRA]: true });
    expect(extras[CONSUMED_COMMAND_EXTRA]).toBeUndefined();

    const { controller, execute, inbox, getCapturedContext } = makeController();
    const envelope = makeEnvelope();

    await controller.scanDueSoonTasks(envelope);

    expect(inbox.has).toHaveBeenCalledWith('w-resource-management', envelope.id);
    expect(execute).toHaveBeenCalledWith({
      runId: 'task-due-soon:2026-12-15T01:00:00.000Z',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3, 2, 1],
    });
    expect(getCapturedContext()).toEqual({
      requestId: 'task-due-soon:2026-12-15T01:00:00.000Z',
      causationId: envelope.id,
      actor: { type: 'system', id: 'w-job-scheduler' },
    });
    expect(inbox.markProcessed).toHaveBeenCalledWith({
      consumer: 'w-resource-management',
      eventId: envelope.id,
      routingKey: SCAN_DUE_SOON_TASKS_COMMAND,
      version: 1,
      source: 'w-job-scheduler',
      processedAt: '2026-12-15T01:00:05.000Z',
    });
  });

  it('does not mark inbox processed when scan fails midway', async () => {
    const { controller, inbox } = makeController({
      executeImpl: async () => {
        throw new Error('batch-failure');
      },
    });

    await expect(controller.scanDueSoonTasks(makeEnvelope())).rejects.toThrow(
      'batch-failure',
    );
    expect(inbox.markProcessed).not.toHaveBeenCalled();
  });

  it('skips handler and marks RMQ duplicate when inbox already recorded the command', async () => {
    const { controller, execute, inbox } = makeController({ has: true });
    const rawMessage = { fields: {}, properties: {} };
    const context = {
      getMessage: () => rawMessage,
    } as unknown as RmqContext;

    await controller.scanDueSoonTasks(makeEnvelope(), context);

    expect(execute).not.toHaveBeenCalled();
    expect(inbox.markProcessed).not.toHaveBeenCalled();
  });

  it('rejects malformed envelopes and unsupported versions with NonRetryableError', async () => {
    const { controller } = makeController();

    await expect(controller.scanDueSoonTasks(null)).rejects.toThrow(
      NonRetryableError,
    );
    await expect(
      controller.scanDueSoonTasks(makeEnvelope({ version: 2 })),
    ).rejects.toThrow(new NonRetryableError('unsupported-version'));

    for (const bad of [
      makeEnvelope({ id: '' }),
      makeEnvelope({ pattern: 'task.other' }),
      makeEnvelope({ target: 'other-service' }),
      makeEnvelope({ correlationId: '  ' }),
      makeEnvelope({ actor: { type: 'user', id: '' } }),
      makeEnvelope({ data: { runId: 'r', scheduledAt: 'bad', timezone: 'UTC' } }),
      makeEnvelope({
        data: {
          runId: 'r',
          scheduledAt: '2026-12-15T01:00:00.000Z',
          timezone: 'Invalid/Zone',
        },
      }),
    ]) {
      await expect(controller.scanDueSoonTasks(bad)).rejects.toThrow(
        NonRetryableError,
      );
    }
  });

  it('validates ScanDueSoonTasksData DTO', async () => {
    const valid = {
      runId: 'task-due-soon:2026-12-15T01:00:00.000Z',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3, 2, 1],
    };

    expect(
      await validate(plainToInstance(ScanDueSoonTasksData, valid)),
    ).toEqual([]);
    const { daysBefore: _omitted, ...withoutDaysBefore } = valid;
    expect(
      await validate(plainToInstance(ScanDueSoonTasksData, withoutDaysBefore)),
    ).toEqual([]);

    for (const bad of [
      { ...valid, runId: '' },
      { ...valid, runId: '   ' },
      { ...valid, scheduledAt: 'not-iso' },
      { ...valid, timezone: 'Invalid/Zone' },
      { ...valid, timezone: '+07:00' },
      { ...valid, timezone: ' Asia/Ho_Chi_Minh ' },
      { ...valid, daysBefore: [] },
      { ...valid, daysBefore: [3, 3] },
      { ...valid, daysBefore: [0] },
      { ...valid, daysBefore: [-1] },
      { ...valid, daysBefore: null },
    ]) {
      expect(
        (await validate(plainToInstance(ScanDueSoonTasksData, bad))).length,
      ).toBeGreaterThan(0);
    }
  });
});
