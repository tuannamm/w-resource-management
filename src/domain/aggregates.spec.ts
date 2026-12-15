import { Project, type ProjectState } from './project/project';
import { Task, type TaskState } from './task/task';
import {
  BudgetReservation,
  TimeEntry,
  Timesheet,
  type TimeEntryState,
} from './time-tracking/time-tracking';

const now = new Date('2026-11-30T12:00:00.000Z');
const projectState = (): ProjectState => ({
  id: 'project',
  key: 'PRJ',
  name: 'Project',
  status: 'active',
  managerId: 'pm',
  managerAssignedBy: 'creator',
  managerAssignedAt: now.toISOString(),
  members: [],
  createdBy: 'creator',
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  version: 1,
  deletedAt: null,
  budgetMinutes: 120,
  consumedMinutes: 30,
  reservedMinutes: 0,
});
const taskState = (): TaskState => ({
  id: 'task',
  projectId: 'project',
  number: 1,
  title: 'Task',
  status: 'in_progress',
  priority: 'medium',
  assigneeId: null,
  reporterId: 'member',
  labels: [],
  createdBy: 'member',
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  version: 1,
  deletedAt: null,
});
const entryState = (): TimeEntryState => ({
  id: 'entry',
  userId: 'member',
  projectId: 'project',
  taskId: 'task',
  workDate: '2026-11-30',
  weekStart: '2026-11-30',
  durationMinutes: 60,
  billable: false,
  createdBy: 'member',
  createdAt: now,
  updatedAt: now,
  version: 1,
});

it('detaches aggregate creation and persistence snapshots from nested caller data', () => {
  const state = projectState();
  const project = Project.create(state);
  state.members = [
    { userId: 'outside', addedBy: 'creator', addedAt: 'before' },
  ];
  expect(project.members).toEqual([]);
  project.addMember('member', 'pm', now.toISOString());
  const snapshot = project.toSnapshot();
  snapshot.members = [];
  expect(project.members.map((member) => member.userId)).toEqual(['member']);
  const entry = TimeEntry.create(entryState());
  entry.toSnapshot().createdAt.setUTCFullYear(2000);
  expect(entry.createdAt).toEqual(now);
});

it('keeps budget capacity and signed consumption changes inside Project methods', () => {
  const project = Project.create(projectState());
  expect(project.reserveBudget(90)).toBe(true);
  expect(project.reserveBudget(15)).toBe(false);
  expect(project.reserveBudget(-15)).toBe(false);
  expect(project.releaseBudget(120)).toBe(false);
  expect(project.commitBudget(120)).toBe(false);
  project.commitBudget(90);
  expect(project.reservedMinutes).toBe(0);
  expect(project.consumedMinutes).toBe(120);
  project.commitBudget(-150, false);
  expect(project.consumedMinutes).toBe(0);
});

it('owns project lifecycle and version changes', () => {
  const project = Project.create(projectState());
  project.update({ name: 'Renamed' });
  project.archive();
  expect(() => project.update({ name: 'Blocked' })).toThrow(
    expect.objectContaining({ code: 'PROJECT_ARCHIVED' }),
  );
  project.restore();
  expect(() => project.delete('later')).toThrow(
    expect.objectContaining({ code: 'PROJECT_NOT_ARCHIVED' }),
  );
  project.archive();
  project.delete('later');
  project.advanceVersion('later');
  expect(project.toSnapshot()).toMatchObject({
    name: 'Renamed',
    deletedAt: 'later',
    version: 2,
    updatedAt: 'later',
  });
});

it('owns task review transitions and clears previous review metadata', () => {
  const task = Task.reconstitute({
    ...taskState(),
    reviewedBy: 'old',
    reviewedAt: 'before',
    reviewNote: 'Old note',
  });
  expect(task.changeStatus('in_review')).toBe(true);
  expect(task.toSnapshot()).not.toHaveProperty('reviewNote');
  expect(() => task.changeStatus('done')).toThrow(
    expect.objectContaining({ code: 'APPROVAL_PENDING' }),
  );
  task.applyDecision('rejected', 'pm', now.toISOString(), 'Revise');
  expect(task.status).toBe('in_progress');
  task.changeStatus('in_review');
  task.applyDecision('approved', 'pm', now.toISOString());
  expect(task.status).toBe('done');
  expect(task.toSnapshot()).not.toHaveProperty('reviewNote');
});

it('keeps the last member baseline across reviewer edits, deletion and approval', () => {
  const member = TimeEntry.create(entryState()).reviseByMember(
    { durationMinutes: 90 },
    now,
  );
  const reviewed = member.reviseByReviewer({ durationMinutes: 30 }, now);
  expect(reviewed.original?.durationMinutes).toBe(90);
  expect(() =>
    reviewed.requireMemberOwned({ userId: 'member', permissions: new Set() }),
  ).toThrow(expect.objectContaining({ code: 'ENTRY_REVIEWED_BY_SM' }));
  const approved = reviewed.approve('sm', now, now);
  const deleted = approved.deleteByReviewer('sm', now);
  expect(deleted.pendingChange).toBe(true);
  expect(deleted.approval?.approvedMinutes).toBe(30);
  expect(deleted.original?.durationMinutes).toBe(90);
  expect(deleted.approve('sm', now, now).approval?.approvedMinutes).toBe(0);
});

it('computes signed round deltas and retains request deduplication after review', () => {
  const sheet = Timesheet.reconstitute({
    id: 'sheet',
    projectId: 'project',
    weekStart: '2026-11-30',
    status: 'submitted',
    roundEntryIds: ['entry', 'fresh'],
    currentApprovalRequestId: 'request',
    createdAt: now,
    updatedAt: now,
    version: 1,
  });
  const approved = TimeEntry.reconstitute({
    ...entryState(),
    durationMinutes: 30,
    approval: { approvedAt: now, approvedBy: 'sm', approvedMinutes: 60 },
    pendingChange: true,
  });
  const fresh = TimeEntry.reconstitute({
    ...entryState(),
    id: 'fresh',
    durationMinutes: 15,
  });
  expect(sheet.roundBreakdown([approved, fresh])).toEqual({
    unapprovedMinutes: 15,
    approvedMinutes: 60,
    currentApprovedMinutes: 30,
    approvedDeltaMinutes: -30,
  });
  expect(sheet.canAcceptRequest('other')).toBe(false);
  const decided = sheet.decide(
    { requestId: 'request', decision: 'approved', decidedBy: 'sm' },
    now,
    now,
  );
  expect(decided.decidedRequestIds).toEqual(['request']);
  expect(decided.toSnapshot()).not.toHaveProperty('currentApprovalRequestId');
  expect(decided.canAcceptRequest('request')).toBe(false);
});

it('keeps nonpositive budget guards distinct from held reservations', () => {
  const reservation = BudgetReservation.create({
    requestId: 'request',
    projectId: 'project',
    timesheetId: 'sheet',
    minutes: -30,
    status: 'held',
    createdAt: now,
    expiresAt: now,
  });
  const guard = reservation.guard();
  expect(guard.minutes).toBe(0);
  expect(guard.settle('committed')).toBeNull();
  expect(guard.settle('released')?.status).toBe('released');
  const held = reservation.hold();
  const committed = held.settle('committed')!;
  expect(committed.id).toBe('request');
  expect(committed.settle('committed')).toBeNull();
});

it('returns a submitted project to active only for its current review round', () => {
  const project = Project.reconstitute({
    id: 'project-return',
    name: 'Return',
    managerId: 'pm',
    status: 'submitted',
    reviewRound: 2,
    version: 3,
    deletedAt: null,
  });
  expect(() => project.returnFromReview(1)).toThrow();
  project.returnFromReview(2);
  project.recordDecision('returned-request');
  expect(project.status).toBe('active');
  expect(project.decidedRequestIds).toEqual(['returned-request']);
  expect(() => project.returnFromReview(2)).toThrow();
});
