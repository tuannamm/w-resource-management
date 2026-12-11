import { Task } from '../../domain/task/task';
import {
  projectParticipantIds,
  resolveUserLabel,
  toProjectListItem,
  toTaskListItem,
} from './list-view.mappers';
import type {
  ProjectListViewRecord,
  TaskListViewRecord,
} from './list-views.types';

const projectRecord: ProjectListViewRecord = {
  id: 'proj-1',
  name: 'Core Platform',
  key: 'PRJ',
  status: 'active',
  managerId: 'pm-1',
  managerName: 'Manager',
  memberCount: 3,
  participantIds: ['pm-1', 'mem-1', 'mem-2'],
  taskCounts: { todo: 1, in_progress: 2, in_review: 3, done: 4 },
  lastActivityAt: '2026-12-06T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  sourceVersion: 9,
};

const taskRecord: TaskListViewRecord = Task.reconstitute({
  id: 'task-1',
  projectId: 'proj-1',
  projectKey: 'PRJ',
  projectName: 'Core Platform',
  key: 'PRJ-7',
  number: 7,
  title: 'Edge case task',
  status: 'in_review',
  priority: 'high',
  dueDate: null,
  assigneeId: null,
  assigneeName: null,
  participantIds: ['pm-1', 'mem-1'],
  approval: { pending: true, approverIds: ['pm-1'] },
  updatedAt: '2026-12-06T12:00:00.000Z',
  createdAt: '2026-12-02T00:00:00.000Z',
  sourceVersion: 5,
});

describe('list-view mappers (edge cases)', () => {
  it('lists the manager only once even when repeated in members', () => {
    expect(
      projectParticipantIds({
        managerId: 'pm-1',
        members: [
          {
            userId: 'pm-1',
            addedBy: 'pm-1',
            addedAt: '2026-12-01T00:00:00.000Z',
          },
          {
            userId: 'mem-1',
            addedBy: 'pm-1',
            addedAt: '2026-12-01T00:00:00.000Z',
          },
          {
            userId: 'pm-1',
            addedBy: 'admin-1',
            addedAt: '2026-12-02T00:00:00.000Z',
          },
          {
            userId: 'mem-1',
            addedBy: 'pm-1',
            addedAt: '2026-12-03T00:00:00.000Z',
          },
        ],
      }),
    ).toEqual(['pm-1', 'mem-1']);

    expect(projectParticipantIds({ managerId: 'pm-1', members: [] })).toEqual([
      'pm-1',
    ]);
  });

  it('returns null for resolveUserLabel when both inputs are missing or blank', () => {
    expect(resolveUserLabel(undefined, undefined)).toBeNull();
    expect(resolveUserLabel(null, null)).toBeNull();
    expect(resolveUserLabel('', '   ')).toBeNull();
    expect(resolveUserLabel('  ', '\t\n ')).toBeNull();
  });

  it('falls back to a trimmed username when displayName is unusable', () => {
    expect(resolveUserLabel(undefined, ' carol ')).toBe('carol');
    expect(resolveUserLabel('', 'dave')).toBe('dave');
    expect(resolveUserLabel(42, 'erin')).toBe('erin');
    expect(resolveUserLabel({ name: 'x' }, '  frank  ')).toBe('frank');
  });

  it('exposes only public fields on ProjectListItem and copies taskCounts', () => {
    const item = toProjectListItem(projectRecord, { userId: 'mem-1' });
    expect(Object.keys(item).sort()).toEqual([
      'createdAt',
      'currentApprovalRequestId',
      'decision',
      'id',
      'key',
      'lastActivityAt',
      'managerId',
      'managerName',
      'memberCount',
      'myRole',
      'name',
      'reviewRound',
      'status',
      'statusBeforeArchive',
      'submittedAt',
      'submittedBy',
      'taskCounts',
      'type',
    ]);
    expect(item).not.toHaveProperty('participantIds');
    expect(item).not.toHaveProperty('sourceVersion');
    expect(item.myRole).toBe('member');

    item.taskCounts.todo = 99;
    expect(projectRecord.taskCounts.todo).toBe(1);
  });

  it('exposes only public fields on TaskListItem and isolates the approval copy', () => {
    const item = toTaskListItem(taskRecord);
    expect(Object.keys(item).sort()).toEqual([
      'approval',
      'assigneeId',
      'assigneeName',
      'createdAt',
      'dueDate',
      'id',
      'key',
      'number',
      'priority',
      'projectId',
      'projectKey',
      'projectName',
      'status',
      'title',
      'type',
      'updatedAt',
    ]);
    expect(item).not.toHaveProperty('participantIds');
    expect(item).not.toHaveProperty('sourceVersion');
    expect(
      toTaskListItem(
        Task.reconstitute({ ...taskRecord, decidedRequestIds: ['req-old'] }),
      ),
    ).not.toHaveProperty('decidedRequestIds');

    item.approval!.approverIds.push('mem-2');
    expect(taskRecord.approval!.approverIds).toEqual(['pm-1']);

    expect(
      toTaskListItem(Task.reconstitute({ ...taskRecord, approval: null }))
        .approval,
    ).toBeNull();
  });
});
