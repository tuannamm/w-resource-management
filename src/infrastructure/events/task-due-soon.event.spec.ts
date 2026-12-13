import { randomUUID } from 'node:crypto';
import { RequestContext } from '@lib-infrastructure/core';
import { routingKeyOf } from '@lib-infrastructure/events';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  TaskDueSoonData,
  TaskDueSoonEvent,
  taskDueSoonEvent,
} from './task-due-soon.event';

const originalSource = process.env.SERVICE_NAME;
afterAll(() => {
  if (originalSource === undefined) delete process.env.SERVICE_NAME;
  else process.env.SERVICE_NAME = originalSource;
});

describe('TaskDueSoonEvent', () => {
  beforeEach(() => {
    process.env.SERVICE_NAME = 'w-resource-management';
  });

  it('declares task.due_soon v1 without activity and preserves system actor + context', () => {
    const data: TaskDueSoonData = {
      taskId: randomUUID(),
      taskKey: 'PRJ-12',
      title: 'Finish report',
      projectId: randomUUID(),
      projectName: 'Core Platform',
      dueDate: '2026-12-18',
      daysLeft: 3,
      assigneeId: randomUUID(),
      managerId: randomUUID(),
    };

    const fromScheduler = RequestContext.run(
      {
        requestId: 'task-due-soon:2026-12-15T01:00:00.000Z',
        causationId: 'cmd-123',
        actor: { type: 'system', id: 'w-job-scheduler' },
      },
      () => taskDueSoonEvent(data),
    );

    expect(routingKeyOf(TaskDueSoonEvent)).toBe('task.due_soon');
    expect(fromScheduler).toMatchObject({
      type: 'task',
      action: 'due_soon',
      version: 1,
      source: 'w-resource-management',
      correlationId: 'task-due-soon:2026-12-15T01:00:00.000Z',
      causationId: 'cmd-123',
      actor: { type: 'system', id: 'w-job-scheduler' },
      data,
    });
    expect(fromScheduler.activity).toBeUndefined();

    const fromUserCtx = RequestContext.run(
      {
        requestId: 'req-user',
        causationId: 'evt-user',
        actor: { type: 'user', id: 'user-1' },
      },
      () => taskDueSoonEvent(data),
    );
    expect(fromUserCtx.actor).toEqual({
      type: 'system',
      id: 'w-resource-management',
    });
    expect(fromUserCtx.correlationId).toBe('req-user');
    expect(fromUserCtx.causationId).toBe('evt-user');
  });

  it('validates TaskDueSoonData including nullable assigneeId and managerId', async () => {
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const base = {
      taskId: randomUUID(),
      taskKey: 'PRJ-12',
      title: 'Finish report',
      projectId: randomUUID(),
      projectName: 'Core Platform',
      dueDate: '2026-12-18',
      daysLeft: 3,
      assigneeId: null,
      managerId: null,
    };

    expect(
      await validate(plainToInstance(TaskDueSoonData, base), options),
    ).toEqual([]);
    expect(
      await validate(
        plainToInstance(TaskDueSoonData, {
          ...base,
          assigneeId: randomUUID(),
          managerId: randomUUID(),
        }),
        options,
      ),
    ).toEqual([]);

    for (const bad of [
      { ...base, taskId: '' },
      { ...base, taskKey: '  ' },
      { ...base, title: '' },
      { ...base, title: 'x'.repeat(201) },
      { ...base, projectId: '' },
      { ...base, projectName: 'x'.repeat(201) },
      { ...base, dueDate: '2026-12-18T00:00:00.000Z' },
      { ...base, dueDate: '2026-02-29' },
      { ...base, daysLeft: 0 },
      { ...base, daysLeft: 1.5 },
      { ...base, assigneeId: '' },
      { ...base, assigneeId: undefined },
      { ...base, managerId: '' },
      { ...base, managerId: undefined },
      { ...base, extra: 'nope' },
    ]) {
      expect(
        (await validate(plainToInstance(TaskDueSoonData, bad), options)).length,
      ).toBeGreaterThan(0);
    }
  });
});
