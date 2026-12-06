import { randomUUID } from 'node:crypto';
import { RequestContext } from '@lib-infrastructure/core';
import { routingKeyOf } from '@lib-infrastructure/events';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { TaskCompletedData, TaskCompletedEvent } from './task-completed.event';

const originalSource = process.env.SERVICE_NAME;
afterAll(() => {
  if (originalSource === undefined) delete process.env.SERVICE_NAME;
  else process.env.SERVICE_NAME = originalSource;
});

it('declares the v1 task.completed contract and preserves request context', () => {
  process.env.SERVICE_NAME = 'w-resource-management';
  const requestId = randomUUID();
  const data = {
    taskTitle: 'Complete task',
    projectName: 'Project',
    taskId: randomUUID(),
    projectId: randomUUID(),
    completedBy: randomUUID(),
    completedAt: '2026-12-05T09:00:00.000Z',
  };
  const event = RequestContext.run(
    { requestId },
    () => new TaskCompletedEvent(data),
  );
  expect(event).toMatchObject({
    type: 'task',
    action: 'completed',
    version: 1,
    source: 'w-resource-management',
    correlationId: requestId,
    data,
  });
  expect(event.activity).toEqual({
    target: { type: 'task', id: data.taskId, label: data.taskTitle },
    scope: { projectId: data.projectId, label: data.projectName },
  });
  expect(routingKeyOf(TaskCompletedEvent)).toBe('task.completed');
});

it('validates the thin completion data', async () => {
  const data = {
    taskTitle: 'Complete task',
    projectName: 'Project',
    taskId: randomUUID(),
    projectId: randomUUID(),
    completedBy: randomUUID(),
    completedAt: '2026-12-05T09:00:00.000Z',
  };
  expect(await validate(plainToInstance(TaskCompletedData, data))).toHaveLength(
    0,
  );
  for (const field of ['taskId', 'projectId', 'completedBy', 'completedAt']) {
    const errors = await validate(
      plainToInstance(TaskCompletedData, { ...data, [field]: 'invalid' }),
    );
    expect(errors.map((error) => error.property)).toContain(field);
  }
});

it.each(['taskTitle', 'projectName'])(
  'rejects missing or blank %s',
  async (field) => {
    for (const value of [undefined, '', ' ', 'x'.repeat(201)]) {
      const errors = await validate(
        plainToInstance(TaskCompletedData, { [field]: value }),
      );
      expect(errors.map((e) => e.property)).toContain(field);
    }
  },
);
