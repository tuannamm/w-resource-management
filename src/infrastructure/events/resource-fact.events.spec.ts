import 'reflect-metadata';
import { findActivityBlockIssues } from '@lib-infrastructure/core';
import { routingKeyOf } from '@lib-infrastructure/events';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  projectRow,
  taskRow,
  timeEntryFact,
  type ResourceFactData,
  type ResourceFactKey,
} from '../../application/facts/resource-facts';
import { Project } from '../../domain/project/project';
import { Task } from '../../domain/task/task';
import { TimeEntry } from '../../domain/time-tracking/time-tracking';
import { OutboxResourceFacts } from './outbox-resource-facts';
import {
  RESOURCE_FACT_DATA,
  RESOURCE_FACT_EVENTS,
} from './resource-fact.events';

const NOW = '2026-12-10T10:00:00.000Z';
const project = Project.reconstitute({
  id: 'p1',
  key: 'PM',
  name: 'Platform',
  status: 'active',
  managerId: 'pm',
  managerAssignedBy: 'pm',
  managerAssignedAt: NOW,
  members: [{ userId: 'u1', addedBy: 'pm', addedAt: NOW }],
  createdBy: 'pm',
  createdAt: NOW,
  updatedAt: NOW,
  version: 4,
  deletedAt: null,
});
const task = Task.reconstitute({
  id: 't1',
  projectId: 'p1',
  number: 7,
  title: 'Build',
  status: 'todo',
  priority: 'medium',
  assigneeId: null,
  reporterId: 'pm',
  labels: [],
  createdBy: 'pm',
  createdAt: NOW,
  updatedAt: NOW,
  version: 2,
  deletedAt: null,
});
const entry = (extra: object = {}) =>
  TimeEntry.reconstitute({
    id: 'e1',
    userId: 'u1',
    projectId: 'p1',
    taskId: 't1',
    workDate: '2026-12-01',
    weekStart: '2026-11-30',
    durationMinutes: 90,
    billable: false,
    createdBy: 'u1',
    createdAt: new Date(NOW),
    updatedAt: new Date(NOW),
    version: 3,
    ...extra,
  });

const row = {
  projectId: 'p1',
  typeId: null,
  projectName: 'Platform',
  key: 'PM',
  status: 'active' as const,
  managerId: 'pm',
  memberIds: ['u1'],
  budgetMinutes: null,
  submittedAt: null,
  entityVersion: 4,
};
const taskData = {
  taskId: 't1',
  projectId: 'p1',
  typeId: null,
  status: 'todo' as const,
  assigneeId: null,
  entityVersion: 2,
};
const values = {
  taskId: 't1',
  userId: 'u1',
  workDate: '2026-12-01',
  weekStart: '2026-11-30',
  minutes: 90,
};
const entryData = {
  entryId: 'e1',
  projectId: 'p1',
  ...values,
  approvedMinutes: null,
  previous: null,
  entityVersion: 3,
};
const sheet = {
  timesheetId: 's1',
  projectId: 'p1',
  weekStart: '2026-11-30',
  entityVersion: 2,
};
const catalogType = {
  typeId: 'ty1',
  code: 'BUG',
  name: 'Bug',
  color: 'err',
  icon: 'alert',
  active: true,
  entityVersion: 2,
};
const PAYLOADS: { [K in ResourceFactKey]: ResourceFactData[K] } = {
  'project.created': row,
  'project.updated': row,
  'project.archived': { ...row, status: 'archived' },
  'project.restored': row,
  'project.deleted': row,
  'project.member_removed': { ...row, userId: 'u2' },
  'project.budget_changed': {
    projectId: 'p1',
    budgetMinutes: null,
    consumedMinutes: 60,
    reservedMinutes: 0,
    budgetSeq: 3,
  },
  'task.created': taskData,
  'task.status_changed': { ...taskData, from: 'todo', to: 'in_progress' },
  'task.assignee_changed': { ...taskData, previousAssigneeId: 'u1' },
  'task.deleted': taskData,
  'task.custom_fields_changed': {
    taskId: 't1',
    projectId: 'p1',
    schemaVersion: 2,
    changedKeys: ['a_field'],
    entityVersion: 3,
  },
  'task.type_changed': { ...taskData, typeId: 'ty2', previousTypeId: 'ty1' },
  'project_type.created': catalogType,
  'project_type.updated': catalogType,
  'project_type.activated': catalogType,
  'project_type.deactivated': { ...catalogType, active: false },
  'task_type.created': catalogType,
  'task_type.updated': catalogType,
  'task_type.activated': catalogType,
  'task_type.deactivated': { ...catalogType, active: false },
  'time_entry.created': entryData,
  'time_entry.updated': {
    ...entryData,
    previous: { ...values, minutes: 60 },
  },
  'time_entry.deleted': { ...entryData, minutes: 0, previous: values },
  'timesheet.approved': { ...sheet, status: 'approved' },
  'timesheet.rejected': { ...sheet, status: 'rejected' },
};

it('builds the exact row payloads from the aggregates', () => {
  expect(projectRow(project)).toEqual(row);
  expect(taskRow(task)).toEqual(taskData);
  expect(timeEntryFact(entry(), null)).toEqual(entryData);
  expect(
    timeEntryFact(
      entry({
        deletedAt: new Date(NOW),
        approval: {
          approvedAt: new Date(NOW),
          approvedBy: 'sm',
          approvedMinutes: 0,
        },
      }),
      entry(),
    ),
  ).toEqual({
    ...entryData,
    minutes: 0,
    approvedMinutes: 0,
    previous: values,
  });
});

it.each(Object.keys(PAYLOADS) as ResourceFactKey[])(
  '%s routes by its key and accepts exactly its payload',
  async (key) => {
    expect(routingKeyOf(RESOURCE_FACT_EVENTS[key])).toBe(key);
    const options = { whitelist: true, forbidNonWhitelisted: true };
    const check = (data: object) =>
      validate(plainToInstance(RESOURCE_FACT_DATA[key], data), options);
    expect(await check(PAYLOADS[key])).toEqual([]);
    expect(await check({ ...PAYLOADS[key], extra: 1 })).toHaveLength(1);
    const id = 'projectId' in PAYLOADS[key] ? 'projectId' : 'typeId';
    expect(await check({ ...PAYLOADS[key], [id]: '' })).toHaveLength(1);
  },
);

it.each(Object.keys(PAYLOADS) as ResourceFactKey[])(
  '%s carries a valid activity block unless it is not a user-visible change',
  async (key) => {
    const published: { activity?: unknown; data: unknown }[] = [];
    const rows: Record<string, object> = {
      projects: { name: 'Platform', key: 'PM' },
      tasks: { number: 7, title: 'Build' },
    };
    const facts = new OutboxResourceFacts(
      { publish: (event: any) => published.push(event), publishAll: () => [] },
      {
        db: {
          collection: (name: string) => ({ findOne: async () => rows[name] }),
        },
      } as never,
      { currentSession: () => undefined },
    );
    await facts.publish(key, PAYLOADS[key] as never);
    expect(published).toHaveLength(1);
    expect(published[0].data).toBe(PAYLOADS[key]);
    if (key === 'project.budget_changed')
      expect(published[0].activity).toBeUndefined();
    else expect(findActivityBlockIssues(published[0].activity)).toEqual([]);
    if (key.startsWith('time_entry.') || key.startsWith('task_type.') || key.startsWith('project_type.') || key === 'task.type_changed') {
      expect(published[0].activity).toMatchObject({ detail: { key, params: expect.any(Object) } });
    }
  },
);
