import {
  computeProjectLastActivityAt,
  computeTaskCounts,
  projectParticipantIds,
  resolveRebuildTaskApproval,
  resolveUserLabel,
  toProjectListItem,
  toTaskListItem,
} from './list-view.mappers';
import type {
  ProjectListViewRecord,
  RebuildApprovalSnapshot,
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

const taskRecord: TaskListViewRecord = {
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
};

function snapshot(
  requestId: string,
  status: RebuildApprovalSnapshot['status'],
  overrides: Partial<Omit<RebuildApprovalSnapshot, 'requestId' | 'status'>> = {},
): RebuildApprovalSnapshot {
  return {
    requestId,
    status,
    approvers: ['pm-1'],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('list-view mappers (edge cases)', () => {
  it('lists the manager only once even when repeated in members', () => {
    expect(
      projectParticipantIds({
        managerId: 'pm-1',
        members: [
          { userId: 'pm-1', addedBy: 'pm-1', addedAt: '2026-12-01T00:00:00.000Z' },
          { userId: 'mem-1', addedBy: 'pm-1', addedAt: '2026-12-01T00:00:00.000Z' },
          { userId: 'pm-1', addedBy: 'admin-1', addedAt: '2026-12-02T00:00:00.000Z' },
          { userId: 'mem-1', addedBy: 'pm-1', addedAt: '2026-12-03T00:00:00.000Z' },
        ],
      }),
    ).toEqual(['pm-1', 'mem-1']);

    expect(
      projectParticipantIds({ managerId: 'pm-1', members: [] }),
    ).toEqual(['pm-1']);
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

  it('computes all-zero task counts for an empty list and for fully deleted tasks', () => {
    expect(computeTaskCounts([])).toEqual({
      todo: 0,
      in_progress: 0,
      in_review: 0,
      done: 0,
    });
    expect(
      computeTaskCounts([
        { status: 'todo', deletedAt: '2026-12-05T00:00:00.000Z' },
        { status: 'in_progress', deletedAt: '2026-12-05T00:00:00.000Z' },
        { status: 'in_review', deletedAt: '2026-12-05T00:00:00.000Z' },
        { status: 'done', deletedAt: '2026-12-05T00:00:00.000Z' },
      ]),
    ).toEqual({ todo: 0, in_progress: 0, in_review: 0, done: 0 });
  });

  it('counts duplicated statuses independently of order and skips deleted ones', () => {
    expect(
      computeTaskCounts([
        { status: 'done', deletedAt: null },
        { status: 'todo', deletedAt: null },
        { status: 'in_review', deletedAt: '2026-12-01T00:00:00.000Z' },
        { status: 'in_progress', deletedAt: null },
        { status: 'todo', deletedAt: null },
        { status: 'in_review', deletedAt: null },
      ]),
    ).toEqual({ todo: 2, in_progress: 1, in_review: 1, done: 1 });
  });

  it('keeps the project timestamp when there are no tasks or all task timestamps are invalid', () => {
    expect(
      computeProjectLastActivityAt('2026-12-05T10:00:00.000Z', []),
    ).toBe('2026-12-05T10:00:00.000Z');
    expect(
      computeProjectLastActivityAt('2026-12-05T10:00:00.000Z', [
        'not-a-date',
        '',
      ]),
    ).toBe('2026-12-05T10:00:00.000Z');
  });

  it('keeps the project timestamp when every task is older', () => {
    expect(
      computeProjectLastActivityAt('2026-12-09T00:00:00.000Z', [
        '2026-12-01T00:00:00.000Z',
        '2026-12-08T23:59:59.000Z',
      ]),
    ).toBe('2026-12-09T00:00:00.000Z');
  });

  it('prefers a valid task timestamp when the project timestamp is unparseable', () => {
    expect(
      computeProjectLastActivityAt('not-a-date', [
        '2026-12-03T00:00:00.000Z',
      ]),
    ).toBe('2026-12-03T00:00:00.000Z');
  });

  it('exposes only public fields on ProjectListItem and copies taskCounts', () => {
    const item = toProjectListItem(projectRecord, { userId: 'mem-1' });
    expect(Object.keys(item).sort()).toEqual([
      'createdAt',
      'id',
      'key',
      'lastActivityAt',
      'managerId',
      'managerName',
      'memberCount',
      'myRole',
      'name',
      'status',
      'taskCounts',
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
      'updatedAt',
    ]);
    expect(item).not.toHaveProperty('participantIds');
    expect(item).not.toHaveProperty('sourceVersion');
    expect(
      toTaskListItem({ ...taskRecord, decidedRequestIds: ['req-old'] }),
    ).not.toHaveProperty('decidedRequestIds');

    item.approval!.approverIds.push('mem-2');
    expect(taskRecord.approval!.approverIds).toEqual(['pm-1']);

    expect(toTaskListItem({ ...taskRecord, approval: null }).approval).toBeNull();
  });

  it('picks the most recently updated pending request among several for the same task', () => {
    expect(
      resolveRebuildTaskApproval(
        [
          snapshot('r-old', 'pending', {
            approvers: ['pm-old'],
            updatedAt: '2026-12-02T00:00:00.000Z',
          }),
          snapshot('r-new', 'pending', {
            approvers: ['pm-new'],
            updatedAt: '2026-12-04T00:00:00.000Z',
          }),
        ],
        'in_review',
        'pm-new',
      ),
    ).toEqual({
      approval: { pending: true, requestId: 'r-new', approverIds: ['pm-new'] },
      decidedRequestIds: [],
    });
  });

  it('lets the pending request win over a newer decided request while in_review', () => {
    expect(
      resolveRebuildTaskApproval(
        [
          snapshot('r-pending', 'pending', {
            updatedAt: '2026-12-02T00:00:00.000Z',
          }),
          snapshot('r-approved', 'approved', {
            approvers: ['pm-2'],
            updatedAt: '2026-12-08T00:00:00.000Z',
          }),
        ],
        'in_review',
        'pm-1',
      ),
    ).toEqual({
      approval: {
        pending: true,
        requestId: 'r-pending',
        approverIds: ['pm-1'],
      },
      decidedRequestIds: ['r-approved'],
    });
  });

  it('breaks approval recency ties by createdAt, then requestId', () => {
    const sameUpdated = '2026-12-05T00:00:00.000Z';
    expect(
      resolveRebuildTaskApproval(
        [
          snapshot('r-a', 'pending', {
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: sameUpdated,
          }),
          snapshot('r-b', 'pending', {
            createdAt: '2026-12-03T00:00:00.000Z',
            updatedAt: sameUpdated,
          }),
        ],
        'in_review',
        'pm-1',
      ).approval?.requestId,
    ).toBe('r-b');

    expect(
      resolveRebuildTaskApproval(
        [
          snapshot('r-b', 'pending', { createdAt: sameUpdated, updatedAt: sameUpdated }),
          snapshot('r-a', 'pending', { createdAt: sameUpdated, updatedAt: sameUpdated }),
        ],
        'in_review',
        'pm-1',
      ).approval?.requestId,
    ).toBe('r-b');
  });

  it('returns the latest decided request with empty approverIds when an in_review task has no pending request', () => {
    expect(
      resolveRebuildTaskApproval(
        [
          snapshot('r-rejected', 'rejected', {
            updatedAt: '2026-12-03T00:00:00.000Z',
          }),
          snapshot('r-approved', 'approved', {
            approvers: ['pm-2'],
            updatedAt: '2026-12-06T00:00:00.000Z',
          }),
        ],
        'in_review',
        'pm-2',
      ),
    ).toEqual({
      approval: {
        pending: false,
        requestId: 'r-approved',
        approverIds: [],
      },
      decidedRequestIds: ['r-approved', 'r-rejected'],
    });
  });

  it('falls back to createdAt when a request has no updatedAt and ignores invalid timestamps symmetrically', () => {
    expect(
      resolveRebuildTaskApproval(
        [snapshot('r-1', 'pending', { createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '' })],
        'in_review',
        'pm-1',
      ),
    ).toEqual({
      approval: { pending: true, requestId: 'r-1', approverIds: ['pm-1'] },
      decidedRequestIds: [],
    });

    const badA = snapshot('r-a', 'pending', {
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: 'bad-1',
    });
    const badB = snapshot('r-b', 'pending', {
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: 'bad-2',
    });
    expect(
      resolveRebuildTaskApproval([badA, badB], 'in_review', 'pm-1').approval?.requestId,
    ).toBe('r-b');
    expect(
      resolveRebuildTaskApproval([badB, badA], 'in_review', 'pm-1').approval?.requestId,
    ).toBe('r-b');
  });
});
