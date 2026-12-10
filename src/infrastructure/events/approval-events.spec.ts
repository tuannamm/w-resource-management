import { randomUUID } from 'node:crypto';
import {
  RequestContext,
  findActivityBlockIssues,
} from '@lib-infrastructure/core';
import { routingKeyOf } from '@lib-infrastructure/events';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ProjectManagerChangedData,
  ProjectManagerChangedEvent,
  TaskReviewRequestedData,
  TaskReviewRequestedEvent,
  TimesheetSubmittedData,
  TimesheetSubmittedEvent,
} from './index';

const originalSource = process.env.SERVICE_NAME;
afterAll(() => {
  if (originalSource === undefined) delete process.env.SERVICE_NAME;
  else process.env.SERVICE_NAME = originalSource;
});

describe('resource approval integration events', () => {
  beforeEach(() => {
    process.env.SERVICE_NAME = 'w-resource-management';
  });

  it('declares timesheet.submitted v1 with activity', async () => {
    const requestId = randomUUID();
    const userId = randomUUID();
    const data = {
      timesheetId: randomUUID(),
      projectId: randomUUID(),
      projectName: 'Core Platform',
      weekStart: '2026-11-30',
      submittedBy: userId,
      entityVersion: 1,
    };
    const event = RequestContext.run(
      { requestId, actor: { type: 'user', id: userId } },
      () => new TimesheetSubmittedEvent(data),
    );
    expect(routingKeyOf(TimesheetSubmittedEvent)).toBe('timesheet.submitted');
    expect(event).toMatchObject({
      type: 'timesheet',
      action: 'submitted',
      version: 1,
      source: 'w-resource-management',
      correlationId: requestId,
      actor: { type: 'user', id: userId },
      data,
    });
    expect(JSON.parse(JSON.stringify(event))).not.toHaveProperty('approval');
    expect(event.activity).toEqual({
      target: {
        type: 'timesheet',
        id: data.timesheetId,
        label: 'Timesheet Core Platform tuần 2026-11-30',
      },
      scope: { projectId: data.projectId, label: 'Core Platform' },
    });
    expect(findActivityBlockIssues(event.activity)).toEqual([]);
    expect(
      await validate(plainToInstance(TimesheetSubmittedData, data)),
    ).toHaveLength(0);

    for (const bad of [
      { ...data, timesheetId: 'bad' },
      { ...data, projectId: 'bad' },
      { ...data, submittedBy: 'bad' },
      { ...data, weekStart: '2026-02-30' },
      { ...data, projectName: '   ' },
      { ...data, projectName: 'x'.repeat(101) },
    ]) {
      expect(
        (await validate(plainToInstance(TimesheetSubmittedData, bad))).length,
      ).toBeGreaterThan(0);
    }
  });

  it('declares task.review_requested v1 with project activity', async () => {
    const requestId = randomUUID();
    const actorId = randomUUID();
    const data = {
      taskId: randomUUID(),
      projectId: randomUUID(),
      taskTitle: 'Implement approval migration',
      projectName: 'Core Platform',
      managerId: randomUUID(),
    };
    const event = RequestContext.run(
      { requestId, actor: { type: 'user', id: actorId } },
      () => new TaskReviewRequestedEvent(data),
    );
    expect(routingKeyOf(TaskReviewRequestedEvent)).toBe(
      'task.review_requested',
    );
    expect(event).toMatchObject({
      type: 'task',
      action: 'review_requested',
      version: 1,
      source: 'w-resource-management',
      correlationId: requestId,
      actor: { type: 'user', id: actorId },
      data,
    });
    expect(JSON.parse(JSON.stringify(event))).not.toHaveProperty('approval');
    expect(event.activity).toEqual({
      target: {
        type: 'task',
        id: data.taskId,
        label: data.taskTitle,
      },
      scope: { projectId: data.projectId, label: data.projectName },
    });
    expect(findActivityBlockIssues(event.activity)).toEqual([]);
    expect(
      await validate(plainToInstance(TaskReviewRequestedData, data)),
    ).toHaveLength(0);

    for (const bad of [
      { ...data, taskId: 'bad' },
      { ...data, projectId: 'bad' },
      { ...data, managerId: 'bad' },
      { ...data, taskTitle: '' },
      { ...data, projectName: 'x'.repeat(201) },
    ]) {
      expect(
        (await validate(plainToInstance(TaskReviewRequestedData, bad))).length,
      ).toBeGreaterThan(0);
    }
  });

  it('declares project.manager_changed v1 with project activity', async () => {
    const requestId = randomUUID();
    const actorId = randomUUID();
    const data = {
      projectId: randomUUID(),
      projectName: 'Core Platform',
      previousManagerId: randomUUID(),
      managerId: randomUUID(),
      key: 'CORE',
      status: 'active',
      memberIds: [],
      budgetMinutes: null,
      submittedAt: null,
      entityVersion: 2,
    };
    const event = RequestContext.run(
      { requestId, actor: { type: 'user', id: actorId } },
      () => new ProjectManagerChangedEvent(data),
    );
    expect(routingKeyOf(ProjectManagerChangedEvent)).toBe(
      'project.manager_changed',
    );
    expect(event).toMatchObject({
      type: 'project',
      action: 'manager_changed',
      version: 1,
      source: 'w-resource-management',
      correlationId: requestId,
      actor: { type: 'user', id: actorId },
      data,
    });
    expect(JSON.parse(JSON.stringify(event))).not.toHaveProperty('approval');
    expect(event.activity).toEqual({
      target: {
        type: 'project',
        id: data.projectId,
        label: data.projectName,
      },
      scope: { projectId: data.projectId, label: data.projectName },
    });
    expect(findActivityBlockIssues(event.activity)).toEqual([]);
    expect(
      await validate(plainToInstance(ProjectManagerChangedData, data)),
    ).toHaveLength(0);

    for (const bad of [
      { ...data, projectId: 'bad' },
      { ...data, previousManagerId: 'bad' },
      { ...data, managerId: 'bad' },
      { ...data, projectName: '   ' },
      { ...data, projectName: 'x'.repeat(201) },
    ]) {
      expect(
        (await validate(plainToInstance(ProjectManagerChangedData, bad)))
          .length,
      ).toBeGreaterThan(0);
    }
  });
});
