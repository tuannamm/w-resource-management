import {
  BudgetReservationMapper,
  TimeEntryMapper,
  TimesheetMapper,
  type EntryRow,
  type ReservationRow,
  type SheetRow,
} from './persistence-mapper';

const date = () => new Date('2026-11-30T12:00:00.000Z');

it('preserves time-entry document shape after attempted getter mutations', () => {
  const row: EntryRow = {
    _id: 'entry',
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
    original: { taskId: 'task', workDate: '2026-11-30', durationMinutes: 30 },
  };
  const entry = TimeEntryMapper.toDomain(row);
  entry.approval!.approvedMinutes = 9999;
  entry.approval!.approvedAt.setUTCFullYear(2030);
  entry.original!.durationMinutes = 9999;
  entry.createdAt.setUTCFullYear(2030);
  expect(TimeEntryMapper.toPersistence(entry)).toEqual(row);
  expect(TimeEntryMapper.toPersistence(entry)).not.toHaveProperty('version');
});

it('preserves timesheet document shape and strips only the internal edit counter', () => {
  const row: SheetRow = {
    _id: 'sheet',
    projectId: 'project',
    weekStart: '2026-11-30',
    status: 'submitted',
    createdAt: date(),
    updatedAt: date(),
    submittedAt: date(),
    reviewedAt: date(),
    roundEntryIds: ['entry'],
    decidedRequestIds: ['previous'],
    version: 1,
    editSeq: 7,
  };
  const sheet = TimesheetMapper.toDomain(row);
  sheet.submittedAt!.setUTCFullYear(2030);
  sheet.reviewedAt!.setUTCFullYear(2030);
  (sheet.roundEntryIds as string[]).push('outside');
  const { editSeq: _editSeq, ...expected } = row;
  expect(TimesheetMapper.toPersistence(sheet)).toEqual(expected);
});

it('preserves reservation document shape after attempted Date mutations', () => {
  const row: ReservationRow = {
    _id: 'request',
    projectId: 'project',
    timesheetId: 'sheet',
    minutes: 60,
    status: 'held',
    createdAt: date(),
    expiresAt: date(),
  };
  const reservation = BudgetReservationMapper.toDomain(row);
  reservation.createdAt.setUTCFullYear(2030);
  reservation.expiresAt.setUTCFullYear(2030);
  expect(BudgetReservationMapper.toPersistence(reservation)).toEqual(row);
});
