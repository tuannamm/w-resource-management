import {
  BudgetReservation,
  TimeEntry,
  Timesheet,
  type TimeEntryState,
  type TimesheetState,
} from './time-tracking';

const date = () => new Date('2026-11-30T12:00:00.000Z');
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
  createdAt: date(),
  updatedAt: date(),
  approval: { approvedAt: date(), approvedBy: 'sm', approvedMinutes: 60 },
  original: {
    taskId: 'original-task',
    workDate: '2026-11-30',
    durationMinutes: 30,
  },
  deletedAt: date(),
  version: 1,
});
const sheetState = (): TimesheetState => ({
  id: 'sheet',
  projectId: 'project',
  weekStart: '2026-11-30',
  status: 'submitted',
  createdAt: date(),
  updatedAt: date(),
  submittedAt: date(),
  reviewedAt: date(),
  roundEntryIds: ['entry'],
  decidedRequestIds: ['previous-request'],
  version: 1,
});

it('detaches every TimeEntry date and nested object returned by getters', () => {
  const entry = TimeEntry.reconstitute(entryState());
  const before = entry.toSnapshot();
  entry.createdAt.setUTCFullYear(2030);
  entry.updatedAt.setUTCFullYear(2030);
  entry.deletedAt!.setUTCFullYear(2030);
  const approval = entry.approval!;
  approval.approvedMinutes = 9999;
  approval.approvedBy = 'outside';
  approval.approvedAt.setUTCFullYear(2030);
  const original = entry.original!;
  original.taskId = 'outside';
  original.workDate = '2030-01-01';
  original.durationMinutes = 9999;
  expect(entry.toSnapshot()).toEqual(before);
  expect(Reflect.set(entry, 'durationMinutes', 9999)).toBe(false);
  expect(entry.toSnapshot()).toEqual(before);
});

it('detaches all Timesheet dates and round/request arrays returned by getters', () => {
  const sheet = Timesheet.reconstitute(sheetState());
  const before = sheet.toSnapshot();
  sheet.createdAt.setUTCFullYear(2030);
  sheet.updatedAt.setUTCFullYear(2030);
  sheet.submittedAt!.setUTCFullYear(2030);
  sheet.reviewedAt!.setUTCFullYear(2030);
  (sheet.roundEntryIds as string[]).push('outside');
  (sheet.decidedRequestIds as string[]).push('outside');
  expect(Reflect.set(sheet, 'status', 'approved')).toBe(false);
  expect(sheet.toSnapshot()).toEqual(before);
});

it('detaches BudgetReservation dates and blocks direct scalar writes', () => {
  const reservation = BudgetReservation.create({
    requestId: 'request',
    projectId: 'project',
    timesheetId: 'sheet',
    minutes: 60,
    status: 'held',
    createdAt: date(),
    expiresAt: date(),
  });
  const before = reservation.toSnapshot();
  reservation.createdAt.setUTCFullYear(2030);
  reservation.expiresAt.setUTCFullYear(2030);
  expect(Reflect.set(reservation, 'minutes', 9999)).toBe(false);
  expect(Reflect.set(reservation, 'expiresAt', new Date('2030-01-01'))).toBe(
    false,
  );
  expect(reservation.toSnapshot()).toEqual(before);
  expect(reservation.settle('committed')!.status).toBe('committed');
  expect(reservation.toSnapshot()).toEqual(before);
});

it('preserves missing and null historical fields without exposing state', () => {
  const state = entryState();
  state.approval = null;
  delete state.original;
  delete state.deletedAt;
  const entry = TimeEntry.reconstitute(state);
  expect(entry.approval).toBeNull();
  expect(entry.original).toBeUndefined();
  expect(entry.deletedAt).toBeUndefined();
  expect(entry.toSnapshot()).toEqual(state);
  expect(entry.toSnapshot()).not.toHaveProperty('original');
  expect(entry.toSnapshot()).not.toHaveProperty('deletedAt');
  expect(Object.keys(entry)).toEqual([]);
});
