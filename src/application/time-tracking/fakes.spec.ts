import {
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
    const limit = filter.limit ?? 10;
    const rows = [...this.sheetRows.values()].filter(
      (row) =>
        (!filter.userId || row.userId === filter.userId) &&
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
