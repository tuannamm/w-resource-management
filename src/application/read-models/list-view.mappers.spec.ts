import { Task } from '../../domain/task/task';
import { Project } from '../../domain/project/project';
import {
  buildProjectListViewRecord,
  buildTaskListViewRecord,
  emptyTaskCounts,
  projectParticipantIds,
  resolveUserLabel,
  shouldApplyProfileVersion,
  shouldApplySourceVersion,
  toProjectListItem,
  toTaskListItem,
} from './list-view.mappers';

const baseProject: Project = Project.reconstitute({
  id: 'proj-1',
  key: 'PRJ',
  name: 'Core Platform',
  status: 'active',
  managerId: 'pm-1',
  managerAssignedBy: 'admin-1',
  managerAssignedAt: '2026-12-01T00:00:00.000Z',
  members: [
    { userId: 'mem-1', addedBy: 'pm-1', addedAt: '2026-12-01T00:00:00.000Z' },
    { userId: 'pm-1', addedBy: 'pm-1', addedAt: '2026-12-01T00:00:00.000Z' },
    { userId: 'mem-2', addedBy: 'pm-1', addedAt: '2026-12-01T00:00:00.000Z' },
  ],
  createdBy: 'admin-1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-05T10:00:00.000Z',
  version: 3,
  deletedAt: null,
});

const baseTask: Task = Task.reconstitute({
  id: 'task-1',
  projectId: 'proj-1',
  number: 7,
  title: 'Implement read model',
  status: 'in_review',
  priority: 'high',
  assigneeId: 'mem-1',
  reporterId: 'pm-1',
  dueDate: '2026-12-15',
  labels: ['backend'],
  createdBy: 'pm-1',
  createdAt: '2026-12-02T00:00:00.000Z',
  updatedAt: '2026-12-06T12:00:00.000Z',
  version: 4,
  deletedAt: null,
});

describe('list-view mappers', () => {
  it('deduplicates participantIds with manager first', () => {
    expect(projectParticipantIds(baseProject)).toEqual([
      'pm-1',
      'mem-1',
      'mem-2',
    ]);
  });

  it('resolves user labels using trimmed displayName, fallback username, or null', () => {
    expect(resolveUserLabel('  Alice Tran  ', 'alice')).toBe('Alice Tran');
    expect(resolveUserLabel('   ', '  alice  ')).toBe('alice');
    expect(resolveUserLabel(undefined, 'bob')).toBe('bob');
    expect(resolveUserLabel(null, '')).toBeNull();
    expect(resolveUserLabel(123, undefined)).toBeNull();
  });

  it('builds project_list_view record and maps ProjectListItem with myRole while hiding internal fields', () => {
    const counts = { todo: 2, in_progress: 1, in_review: 1, done: 3 };
    const record = buildProjectListViewRecord(
      baseProject,
      'Manager Name',
      counts,
      '2026-12-06T12:00:00.000Z',
    );
    expect(record).toEqual({
      id: 'proj-1',
      name: 'Core Platform',
      key: 'PRJ',
      status: 'active',
      reviewRound: 0,
      submittedAt: null,
      submittedBy: null,
      decision: null,
      statusBeforeArchive: null,
      currentApprovalRequestId: null,
      managerId: 'pm-1',
      managerName: 'Manager Name',
      memberCount: 3,
      participantIds: ['pm-1', 'mem-1', 'mem-2'],
      taskCounts: counts,
      budgetMinutes: null,
      consumedMinutes: 0,
      reservedMinutes: 0,
      lastActivityAt: '2026-12-06T12:00:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
      sourceVersion: 3,
    });

    const pmItem = toProjectListItem(record, { userId: 'pm-1' });
    expect(pmItem.myRole).toBe('manager');
    expect(pmItem).not.toHaveProperty('participantIds');
    expect(pmItem).not.toHaveProperty('sourceVersion');

    expect(toProjectListItem(record, { userId: 'mem-1' }).myRole).toBe(
      'member',
    );
    expect(toProjectListItem(record, { userId: 'outsider' }).myRole).toBeNull();
  });

  it('builds task_list_view record and maps TaskListItem while hiding internal fields', () => {
    const record = buildTaskListViewRecord(
      baseTask,
      baseProject,
      'Member One',
      { pending: true, requestId: 'req-1', approverIds: ['pm-1'] },
    );
    expect(record).toEqual(
      Task.reconstitute({
        id: 'task-1',
        projectId: 'proj-1',
        projectKey: 'PRJ',
        projectName: 'Core Platform',
        key: 'PRJ-7',
        number: 7,
        title: 'Implement read model',
        status: 'in_review',
        priority: 'high',
        dueDate: '2026-12-15',
        assigneeId: 'mem-1',
        assigneeName: 'Member One',
        participantIds: ['pm-1', 'mem-1', 'mem-2'],
        approval: {
          pending: true,
          requestId: 'req-1',
          approverIds: ['pm-1'],
        },
        updatedAt: '2026-12-06T12:00:00.000Z',
        createdAt: '2026-12-02T00:00:00.000Z',
        sourceVersion: 4,
      }),
    );

    const item = toTaskListItem(record);
    expect(item).not.toHaveProperty('participantIds');
    expect(item).not.toHaveProperty('sourceVersion');
    expect(item.approval).toEqual({ pending: true, approverIds: ['pm-1'] });
    expect(item.approval).not.toHaveProperty('requestId');

    const unassigned = buildTaskListViewRecord(
      Task.reconstitute({ ...baseTask, assigneeId: null, dueDate: undefined }),
      baseProject,
      null,
      null,
    );
    expect(unassigned.dueDate).toBeNull();
    expect(unassigned.assigneeName).toBeNull();
    expect(unassigned.approval).toBeNull();
  });

  it('builds empty taskCounts with all zero statuses', () => {
    expect(emptyTaskCounts()).toEqual({
      todo: 0,
      in_progress: 0,
      in_review: 0,
      done: 0,
    });
  });

  it('guards sourceVersion and profileVersion', () => {
    expect(shouldApplySourceVersion(undefined, 1)).toBe(true);
    expect(shouldApplySourceVersion(2, 3)).toBe(true);
    expect(shouldApplySourceVersion(2, 2)).toBe(false);
    expect(shouldApplySourceVersion(3, 2)).toBe(false);

    expect(shouldApplyProfileVersion(undefined, 1)).toBe(true);
    expect(shouldApplyProfileVersion(null, 1)).toBe(true);
    expect(shouldApplyProfileVersion(0, 1)).toBe(true);
    expect(shouldApplyProfileVersion(2, 3)).toBe(true);
    expect(shouldApplyProfileVersion(2, 2)).toBe(false);
    expect(shouldApplyProfileVersion(3, 2)).toBe(false);
    expect(shouldApplyProfileVersion(0, 0)).toBe(false);
  });
});
