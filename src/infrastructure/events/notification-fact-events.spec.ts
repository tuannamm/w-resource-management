import { randomUUID } from 'node:crypto';
import {
  RequestContext,
  findActivityBlockIssues,
} from '@lib-infrastructure/core';
import { routingKeyOf } from '@lib-infrastructure/events';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  ProjectMemberAddedData,
  ProjectMemberAddedEvent,
  TaskAssignedData,
  TaskAssignedEvent,
} from './index';

const originalSource = process.env.SERVICE_NAME;
afterAll(() => {
  if (originalSource === undefined) delete process.env.SERVICE_NAME;
  else process.env.SERVICE_NAME = originalSource;
});

describe('notification fact integration events', () => {
  beforeEach(() => {
    process.env.SERVICE_NAME = 'w-resource-management';
  });

  it('declares task.assigned v1 with activity and validates optional previousAssigneeId', async () => {
    const requestId = randomUUID();
    const actorId = randomUUID();
    const baseData = {
      taskId: randomUUID(),
      projectId: randomUUID(),
      taskTitle: 'Implement notification events',
      projectName: 'Core Platform',
      assigneeId: randomUUID(),
      status: 'todo',
      entityVersion: 1,
    };
    const event = RequestContext.run(
      { requestId, actor: { type: 'user', id: actorId } },
      () => new TaskAssignedEvent(baseData),
    );
    expect(routingKeyOf(TaskAssignedEvent)).toBe('task.assigned');
    expect(event).toMatchObject({
      type: 'task',
      action: 'assigned',
      version: 1,
      source: 'w-resource-management',
      correlationId: requestId,
      actor: { type: 'user', id: actorId },
      data: baseData,
    });
    expect(event.activity).toEqual({
      target: {
        type: 'task',
        id: baseData.taskId,
        label: baseData.taskTitle,
      },
      scope: { projectId: baseData.projectId, label: baseData.projectName },
    });
    expect(findActivityBlockIssues(event.activity)).toEqual([]);
    expect(
      await validate(plainToInstance(TaskAssignedData, baseData)),
    ).toHaveLength(0);

    const withPrevious = {
      ...baseData,
      previousAssigneeId: randomUUID(),
    };
    expect(
      await validate(plainToInstance(TaskAssignedData, withPrevious)),
    ).toHaveLength(0);

    for (const bad of [
      { ...baseData, taskId: 'bad' },
      { ...baseData, projectId: 'bad' },
      { ...baseData, assigneeId: 'bad' },
      { ...baseData, previousAssigneeId: 'bad' },
      { ...baseData, previousAssigneeId: null },
      { ...baseData, taskTitle: '' },
      { ...baseData, taskTitle: '   ' },
      { ...baseData, taskTitle: 'x'.repeat(201) },
      { ...baseData, projectName: '' },
      { ...baseData, projectName: 'x'.repeat(201) },
    ]) {
      expect(
        (await validate(plainToInstance(TaskAssignedData, bad))).length,
      ).toBeGreaterThan(0);
    }
  });

  it('declares project.member_added v1 with project activity', async () => {
    const requestId = randomUUID();
    const actorId = randomUUID();
    const data = {
      projectId: randomUUID(),
      projectName: 'Core Platform',
      userId: randomUUID(),
      key: 'CORE',
      status: 'active',
      managerId: randomUUID(),
      memberIds: [],
      budgetMinutes: null,
      submittedAt: null,
      entityVersion: 1,
    };
    const event = RequestContext.run(
      { requestId, actor: { type: 'user', id: actorId } },
      () => new ProjectMemberAddedEvent(data),
    );
    expect(routingKeyOf(ProjectMemberAddedEvent)).toBe('project.member_added');
    expect(event).toMatchObject({
      type: 'project',
      action: 'member_added',
      version: 1,
      source: 'w-resource-management',
      correlationId: requestId,
      actor: { type: 'user', id: actorId },
      data,
    });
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
      await validate(plainToInstance(ProjectMemberAddedData, data)),
    ).toHaveLength(0);

    for (const bad of [
      { ...data, projectId: 'bad' },
      { ...data, userId: 'bad' },
      { ...data, projectName: '' },
      { ...data, projectName: '   ' },
      { ...data, projectName: 'x'.repeat(201) },
    ]) {
      expect(
        (await validate(plainToInstance(ProjectMemberAddedData, bad))).length,
      ).toBeGreaterThan(0);
    }
  });
});
