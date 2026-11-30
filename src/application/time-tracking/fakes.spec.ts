import {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
  type EntryFilter,
  type SheetFilter,
} from './ports';
import {
  fail,
  type ProjectFacts,
  type TimeEntry,
  type Timesheet,
} from '../../domain/time-tracking/time-tracking';
export class FakeRepository extends TimeTrackingRepository {
  entryRows = new Map<string, TimeEntry>();
  sheetRows = new Map<string, Timesheet>();
  async entry(id: string, userId: string) {
    const row = this.entryRows.get(id);
    return row?.userId === userId ? row : null;
  }
  async entries(filter: EntryFilter) {
    return [...this.entryRows.values()]
      .filter(
        (row) =>
          (!filter.userId || row.userId === filter.userId) &&
          (!filter.projectId || row.projectId === filter.projectId) &&
          row.workDate >= filter.from &&
          row.workDate <= filter.to,
      )
      .sort(
        (a, b) =>
          a.workDate.localeCompare(b.workDate) ||
          a.createdAt.getTime() - b.createdAt.getTime(),
      );
  }
  async idempotentEntry(userId: string, key: string) {
    return (
      [...this.entryRows.values()].find(
        (row) => row.createdBy === userId && row.idempotencyKey === key,
      ) ?? null
    );
  }
  async createEntry(entry: TimeEntry) {
    this.entryRows.set(entry.id, entry);
    return entry;
  }
  async updateEntry(entry: TimeEntry) {
    this.entryRows.set(entry.id, entry);
  }
  async deleteEntry(id: string) {
    this.entryRows.delete(id);
  }
  async sheetForWeek(userId: string, weekStart: string) {
    return (
      [...this.sheetRows.values()].find(
        (row) => row.userId === userId && row.weekStart === weekStart,
      ) ?? null
    );
  }
  async sheet(id: string) {
    return this.sheetRows.get(id) ?? null;
  }
  async sheets(filter: SheetFilter) {
    const rows = [...this.sheetRows.values()].filter(
      (row) =>
        (!filter.userId || row.userId === filter.userId) &&
        (!filter.weekStart || row.weekStart === filter.weekStart) &&
        (!filter.status || row.status === filter.status),
    );
    return {
      items: rows.slice(
        (filter.page - 1) * filter.limit,
        filter.page * filter.limit,
      ),
      total: rows.length,
    };
  }
  async saveSheet(sheet: Timesheet, expected: number) {
    const old = await this.sheetForWeek(sheet.userId, sheet.weekStart);
    if ((old?.version ?? 0) !== expected) fail('CONCURRENT_UPDATE');
    this.sheetRows.set(sheet.id, sheet);
  }
}
export class FakeFacts extends ProjectFactsPort {
  value: ProjectFacts | null = {
    id: 'project',
    status: 'active',
    managerId: 'pm',
    members: [{ userId: 'owner' }],
  };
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
it('fake clock supplies a stable local date', () =>
  expect(new FakeClock().today()).toBe('2026-12-01'));
