import 'reflect-metadata';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import { parseGatewayInput as parse } from '@lib-infrastructure/gateway-rpc/worker';
import { GetTaskCustomFieldsBatchQuery } from '../../../application/queries/task.queries';
import { TaskController } from '../task.controller';
import { BatchTaskCustomFieldsInput } from './inputs';

describe('BatchTaskCustomFieldsInput and TaskController', () => {
  it('accepts 1 to 100 unique non-blank task ids', () => {
    expect(
      parse(BatchTaskCustomFieldsInput, { taskIds: ['dx-task-1'] }),
    ).toEqual({ taskIds: ['dx-task-1'] });

    const hundred = Array.from({ length: 100 }, (_, i) => `dx-task-${i + 1}`);
    expect(
      parse(BatchTaskCustomFieldsInput, { taskIds: hundred }),
    ).toEqual({ taskIds: hundred });
  });

  it('rejects an empty list with VALIDATION_ERROR 400', () => {
    expect(() =>
      parse(BatchTaskCustomFieldsInput, { taskIds: [] }),
    ).toThrow(
      expect.objectContaining({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        details: { fields: ['taskIds'] },
      }),
    );
  });

  it('rejects 101 ids with VALIDATION_ERROR 400', () => {
    const tooMany = Array.from({ length: 101 }, (_, i) => `dx-task-${i + 1}`);
    expect(() =>
      parse(BatchTaskCustomFieldsInput, { taskIds: tooMany }),
    ).toThrow(
      expect.objectContaining({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        details: { fields: ['taskIds'] },
      }),
    );
  });

  it('rejects duplicate ids with VALIDATION_ERROR 400', () => {
    expect(() =>
      parse(BatchTaskCustomFieldsInput, {
        taskIds: ['dx-task-1', 'dx-task-2', 'dx-task-1'],
      }),
    ).toThrow(
      expect.objectContaining({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        details: { fields: ['taskIds'] },
      }),
    );
  });

  it.each<[string, Record<string, unknown>, string[]]>([
    ['missing taskIds', {}, ['taskIds']],
    ['non-array taskIds', { taskIds: 'dx-task-1' }, ['taskIds']],
    ['null taskIds', { taskIds: null }, ['taskIds']],
    ['empty string id', { taskIds: [''] }, ['taskIds']],
    ['whitespace-only id', { taskIds: ['dx-task-1', '   '] }, ['taskIds']],
    ['tab-only id', { taskIds: ['\t'] }, ['taskIds']],
    ['non-string item', { taskIds: [123] }, ['taskIds']],
    ['null item', { taskIds: [null] }, ['taskIds']],
    ['extra unknown property', { taskIds: ['dx-task-1'], extra: true }, ['extra']],
  ])('rejects invalid input (%s) with VALIDATION_ERROR 400', (_label, payload, expectedFields) => {
    expect(() => parse(BatchTaskCustomFieldsInput, payload)).toThrow(
      expect.objectContaining({
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        details: { fields: expectedFields },
      }),
    );
  });

  it('delegates resource.tasks.customFields.batch to GetTaskCustomFieldsBatchQuery', async () => {
    const execute = jest.fn(async () => ({
      items: [
        {
          taskId: 'dx-task-1',
          typeId: 'dx-type-1',
          schemaVersion: 2,
          customFields: { sev: 'high' },
        },
      ],
    }));
    const controller = new TaskController(
      {} as CommandBus,
      { execute } as unknown as QueryBus,
    );
    const actor: GatewayActor = {
      userId: 'dx-user-1',
      issuer: 'https://issuer.example',
      permissions: new Set(['projects:read-all']),
    };
    const input = parse(BatchTaskCustomFieldsInput, {
      taskIds: ['dx-task-1'],
    });

    await expect(
      controller.getTaskCustomFieldsBatch(input, actor),
    ).resolves.toEqual({
      items: [
        {
          taskId: 'dx-task-1',
          typeId: 'dx-type-1',
          schemaVersion: 2,
          customFields: { sev: 'high' },
        },
      ],
    });
    expect(execute).toHaveBeenCalledTimes(1);
    const dispatched = execute.mock.calls[0][0];
    expect(dispatched).toBeInstanceOf(GetTaskCustomFieldsBatchQuery);
    expect(dispatched).toEqual(
      new GetTaskCustomFieldsBatchQuery(actor, ['dx-task-1']),
    );
  });
});
