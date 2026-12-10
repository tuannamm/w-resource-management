import { Project } from '../../domain/project/project';
import {
  ApprovalRequestStatusPort,
  type ApprovalRequestStatus,
  BudgetRepository,
  type ReserveOutcome,
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
  UserLabelReaderPort,
  type EntryFilter,
  type MyEntryPageFilter,
  type ProjectEntryPageFilter,
  type SheetFilter,
} from './ports';
import {
  fail,
  BudgetReservation,
  type BudgetSnapshot,
  type ProjectFacts,
  TimeEntry,
  Timesheet,
} from '../../domain/time-tracking/time-tracking';
export class FakeRepository extends TimeTrackingRepository {
  entryRows = new Map<string, TimeEntry>();
  sheetRows = new Map<string, Timesheet>();
  async entry(id: string) {
    const row = this.entryRows.get(id);
    return row && !row.deletedAt ? row : null;
  }
  async entries(filter: EntryFilter) {
    return [...this.entryRows.values()]
      .filter(
        (row) =>
          (!filter.userId || row.userId === filter.userId) &&
          (!filter.projectId || row.projectId === filter.projectId) &&
          (filter.includeDeleted || !row.deletedAt) &&
          row.workDate >= filter.from &&
          row.workDate <= filter.to,
      )
      .sort(
        (a, b) =>
          a.workDate.localeCompare(b.workDate) || a.id.localeCompare(b.id),
      );
  }
  async listMyEntries(userId: string, filter: MyEntryPageFilter) {
    const limit = filter.limit ?? 20;
    const rows = (
      await this.entries({ userId, from: filter.from, to: filter.to })
    ).sort((a, b) => {
      const dir = filter.order === 'asc' ? 1 : -1;
      return (
        dir * (a.workDate.localeCompare(b.workDate) || a.id.localeCompare(b.id))
      );
    });
    const hasNext = rows.length > limit;
    return {
      items: rows.slice(0, limit),
      pageInfo: {
        limit,
        hasNext,
        hasPrev: false,
        nextCursor: hasNext ? `fake:${limit}` : null,
        prevCursor: null,
      },
    };
  }
  async listProjectEntries(projectId: string, filter: ProjectEntryPageFilter) {
    const limit = filter.limit ?? 20;
    const rows = (
      await this.entries({
        projectId,
        userId: filter.userId,
        from: filter.from,
        to: filter.to,
      })
    ).sort((a, b) => {
      const dir = filter.order === 'asc' ? 1 : -1;
      return (
        dir * (a.workDate.localeCompare(b.workDate) || a.id.localeCompare(b.id))
      );
    });
    const hasNext = rows.length > limit;
    return {
      items: rows.slice(0, limit),
      pageInfo: {
        limit,
        hasNext,
        hasPrev: false,
        nextCursor: hasNext ? `fake:${limit}` : null,
        prevCursor: null,
      },
    };
  }
  async idempotentEntry(userId: string, key: string) {
    return (
      [...this.entryRows.values()].find(
        (row) =>
          row.createdBy === userId &&
          row.idempotencyKey === key &&
          !row.deletedAt,
      ) ?? null
    );
  }
  async createEntry(entry: TimeEntry) {
    this.entryRows.set(entry.id, entry);
    return entry;
  }
  async updateEntry(entry: TimeEntry, expectedVersion?: number) {
    const current = this.entryRows.get(entry.id);
    if (!current) fail('TIME_ENTRY_NOT_FOUND');
    if (
      expectedVersion !== undefined &&
      (current.version ?? 1) !== expectedVersion
    ) {
      fail('CONCURRENT_UPDATE');
    }
    this.entryRows.set(
      entry.id,
      TimeEntry.reconstitute({ ...entry.toSnapshot() }),
    );
  }
  async deleteEntry(id: string, userId: string, expectedVersion?: number) {
    const current = this.entryRows.get(id);
    if (!current || current.deletedAt || current.userId !== userId)
      fail('TIME_ENTRY_NOT_FOUND');
    if (current.approval || current.addedBySm || current.editedBySm)
      fail('CONCURRENT_UPDATE');
    if (
      expectedVersion !== undefined &&
      (current.version ?? 1) !== expectedVersion
    )
      fail('CONCURRENT_UPDATE');
    this.entryRows.delete(id);
  }
  async lockWeekForMemberWrite(
    projectId: string,
    weekStart: string,
    now: Date,
    newSheetId: string,
  ) {
    const existing = await this.sheetForWeek(projectId, weekStart);
    if (existing) {
      if (existing.status === 'submitted') fail('TIMESHEET_LOCKED');
      return;
    }
    this.sheetRows.set(
      newSheetId,
      Timesheet.reconstitute({
        id: newSheetId,
        projectId,
        weekStart,
        status: 'draft',
        createdAt: now,
        updatedAt: now,
        version: 0,
      }),
    );
  }
  async sheetForWeek(projectId: string, weekStart: string) {
    return (
      [...this.sheetRows.values()].find(
        (row) => row.projectId === projectId && row.weekStart === weekStart,
      ) ?? null
    );
  }
  async sheet(id: string) {
    return this.sheetRows.get(id) ?? null;
  }
  async sheets(filter: SheetFilter) {
    const limit = filter.limit ?? 10;
    const rows = [...this.sheetRows.values()].filter(
      (row) =>
        row.projectId === filter.projectId &&
        !(row.status === 'draft' && row.version === 0) &&
        (!filter.weekStart || row.weekStart === filter.weekStart) &&
        (!filter.status || row.status === filter.status),
    );
    const hasNext = rows.length > limit;
    return {
      items: rows.slice(0, limit),
      pageInfo: {
        limit,
        hasNext,
        hasPrev: false,
        nextCursor: hasNext ? `fake:${limit}` : null,
        prevCursor: null,
      },
    };
  }
  async saveSheet(sheet: Timesheet, expected: number) {
    const old = await this.sheetForWeek(sheet.projectId, sheet.weekStart);
    if ((old?.version ?? 0) !== expected) fail('CONCURRENT_UPDATE');
    this.sheetRows.set(sheet.id, sheet);
  }
  async saveDecidedSheet(sheet: Timesheet, expected: number) {
    await this.saveSheet(sheet, expected);
  }
  async attachApprovalRequest(sheetId: string, requestId: string) {
    const row = this.sheetRows.get(sheetId);
    if (
      !row ||
      row.status !== 'submitted' ||
      row.decidedRequestIds?.includes(requestId) ||
      (row.currentApprovalRequestId &&
        row.currentApprovalRequestId !== requestId)
    )
      return false;
    this.sheetRows.set(
      sheetId,
      Timesheet.reconstitute({
        ...row.toSnapshot(),
        currentApprovalRequestId: requestId,
      }),
    );
    return true;
  }
  async lockSheetForEdit(sheetId: string) {
    const row = this.sheetRows.get(sheetId);
    return row?.status === 'submitted' && !row.reservationRequestId;
  }
  async attachReservation(sheetId: string, requestId: string) {
    const row = this.sheetRows.get(sheetId);
    if (
      row?.status !== 'submitted' ||
      row.decidedRequestIds?.includes(requestId) ||
      (row.currentApprovalRequestId &&
        row.currentApprovalRequestId !== requestId) ||
      (row.reservationRequestId && row.reservationRequestId !== requestId)
    )
      return false;
    this.sheetRows.set(
      sheetId,
      Timesheet.reconstitute({
        ...row.toSnapshot(),
        reservationRequestId: requestId,
      }),
    );
    return true;
  }
  async clearReservation(sheetId: string, requestId: string) {
    const row = this.sheetRows.get(sheetId);
    if (row?.reservationRequestId !== requestId) return;
    const { reservationRequestId: _drop, ...rest } = row.toSnapshot();
    this.sheetRows.set(sheetId, Timesheet.reconstitute(rest));
  }
}
/** In-memory budget with the same arithmetic as the Mongo repository. */
export class FakeBudget extends BudgetRepository {
  snapshots = new Map<string, BudgetSnapshot>();
  rows = new Map<string, BudgetReservation>();
  expire(requestId: string, expiresAt: Date): BudgetReservation {
    const expired = BudgetReservation.reconstitute({
      ...this.rows.get(requestId)!.toSnapshot(),
      expiresAt,
    });
    this.rows.set(requestId, expired);
    return expired;
  }
  setProject(projectId: string, budgetMinutes: number | null) {
    this.snapshots.set(projectId, {
      projectId,
      budgetMinutes,
      consumedMinutes: 0,
      reservedMinutes: 0,
    });
  }
  async snapshot(projectId: string) {
    return this.snapshots.get(projectId) ?? null;
  }
  async reservation(requestId: string) {
    return this.rows.get(requestId) ?? null;
  }
  async reserve(reservation: BudgetReservation): Promise<ReserveOutcome> {
    const existing = this.rows.get(reservation.requestId);
    if (existing && existing.status !== 'released')
      return { ok: true, reservation: existing };
    const snap = this.snapshots.get(reservation.projectId)!;
    const used = snap.consumedMinutes + snap.reservedMinutes;
    if (
      snap.budgetMinutes !== null &&
      used + reservation.minutes > snap.budgetMinutes
    )
      return { ok: false, snapshot: { ...snap } };
    snap.reservedMinutes += reservation.minutes;
    const held = BudgetReservation.reconstitute({
      ...reservation.toSnapshot(),
      status: 'held' as const,
    });
    this.rows.set(held.requestId, held);
    return { ok: true, reservation: held };
  }
  async recordGuard(reservation: BudgetReservation) {
    this.rows.set(
      reservation.requestId,
      BudgetReservation.reconstitute({
        ...reservation.toSnapshot(),
        minutes: 0,
        status: 'guarded',
      }),
    );
  }
  private settle(requestId: string, to: 'committed' | 'released') {
    const row = this.rows.get(requestId);
    if (
      !row ||
      (row.status !== 'held' &&
        !(to === 'released' && row.status === 'guarded'))
    )
      return null;
    const snap = this.snapshots.get(row.projectId)!;
    snap.reservedMinutes -= row.minutes;
    if (to === 'committed') snap.consumedMinutes += row.minutes;
    const next = BudgetReservation.reconstitute({
      ...row.toSnapshot(),
      status: to,
    });
    this.rows.set(requestId, next);
    return next;
  }
  async commit(requestId: string) {
    return this.settle(requestId, 'committed');
  }
  async release(requestId: string) {
    return this.settle(requestId, 'released');
  }
  async commitWithoutHold(reservation: BudgetReservation) {
    const snapshot = this.snapshots.get(reservation.projectId)!;
    snapshot.consumedMinutes = Math.max(
      0,
      snapshot.consumedMinutes + reservation.minutes,
    );
    this.rows.set(
      reservation.requestId,
      BudgetReservation.reconstitute({
        ...reservation.toSnapshot(),
        status: 'committed',
      }),
    );
  }
  async heldForTimesheet(timesheetId: string) {
    return [...this.rows.values()].filter(
      (row) => row.timesheetId === timesheetId && row.status === 'held',
    );
  }
  async expiredHeld(now: Date, limit: number, skip = 0) {
    return [...this.rows.values()]
      .filter(
        (row) =>
          (row.status === 'held' || row.status === 'guarded') &&
          row.expiresAt < now,
      )
      .slice(skip, skip + limit)
      .map((row) => row.requestId);
  }
}
export class FakeApprovalStatus extends ApprovalRequestStatusPort {
  defaultStatus: ApprovalRequestStatus = 'rejected';
  statuses = new Map<string, ApprovalRequestStatus>();
  failWith?: Error;
  async status(requestId: string): Promise<ApprovalRequestStatus> {
    if (this.failWith) throw this.failWith;
    return this.statuses.get(requestId) ?? this.defaultStatus;
  }
}
export class FakeFacts extends ProjectFactsPort {
  value: ProjectFacts | null = Project.reconstitute({
    id: 'project',
    name: 'Project',
    status: 'active',
    managerId: 'pm',
    members: [{ userId: 'owner' }],
  });
  validTask = true;
  async project(_id: string) {
    return this.value;
  }
  async taskBelongsTo(_taskId: string, _projectId: string) {
    return this.validTask;
  }
}
export class FakeClock extends Clock {
  now() {
    return new Date('2026-11-30T18:00:00Z');
  }
  today() {
    return '2026-12-01';
  }
}
export class FakeIds extends IdGenerator {
  seq = 0;
  next() {
    return `00000000-0000-4000-8000-${String(++this.seq).padStart(12, '0')}`;
  }
}
export class FakeUserLabels extends UserLabelReaderPort {
  labels = new Map<string, string>();
  versions = new Map<string, number>();
  async readLabel(userId: string) {
    return this.labels.get(userId) ?? null;
  }
  async readLabelSnapshot(userId: string) {
    return {
      label: this.labels.get(userId) ?? null,
      profileVersion: this.versions.get(userId) ?? 0,
    };
  }
}
it('fake clock supplies a stable local date', () =>
  expect(new FakeClock().today()).toBe('2026-12-01'));
