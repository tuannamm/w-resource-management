import { paginate, type UnitOfWork } from '@lib-infrastructure/database';
import { Schema, type Connection, type Model } from 'mongoose';
import {
  fail,
  type TimeEntry,
  type Timesheet,
} from '../../../../domain/time-tracking/time-tracking';
import type { Page } from '../../../../application/ports/resource.ports';
import {
  TimeTrackingRepository,
  type EntryFilter,
  type MyEntryPageFilter,
  type ProjectEntryPageFilter,
  type SheetFilter,
} from '../../../../application/time-tracking/ports';
import {
  timeEntryListSpec,
  timesheetListSpec,
} from '../../../../bootstrap/list-specs';

type EntryRow = Omit<TimeEntry, 'id'> & { _id: string };
type SheetRow = Omit<Timesheet, 'id'> & { _id: string };

const entrySchema = new Schema<EntryRow>(
  {
    _id: String,
    userId: { type: String, required: true },
    projectId: String,
    taskId: { type: String, default: null },
    workDate: { type: String, required: true },
    weekStart: String,
    durationMinutes: Number,
    note: String,
    billable: Boolean,
    createdBy: String,
    idempotencyKey: String,
    createdAt: Date,
    updatedAt: Date,
  },
  { collection: 'time_entries', versionKey: false },
);
entrySchema.index({ userId: 1, workDate: 1, _id: 1 });
entrySchema.index({ projectId: 1, workDate: 1, _id: 1 });
entrySchema.index({ projectId: 1, userId: 1, workDate: 1, _id: 1 });
entrySchema.index({ userId: 1, weekStart: 1 });
entrySchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);

const sheetSchema = new Schema<SheetRow>(
  {
    _id: String,
    userId: String,
    weekStart: { type: String, required: true },
    status: String,
    submittedAt: Date,
    reviewedBy: String,
    reviewedAt: Date,
    reviewNote: String,
    createdAt: Date,
    updatedAt: Date,
    version: Number,
  },
  { collection: 'timesheets', versionKey: false },
);
sheetSchema.index({ userId: 1, weekStart: 1 }, { unique: true });
sheetSchema.index({ weekStart: 1, _id: 1 });
sheetSchema.index({ status: 1, weekStart: 1, _id: 1 });
sheetSchema.index({ userId: 1, weekStart: 1, _id: 1 });
sheetSchema.index({ status: 1, userId: 1, weekStart: 1, _id: 1 });

function entryOf(row: EntryRow): TimeEntry {
  const { _id, ...rest } = row;
  return { ...rest, id: _id };
}
function sheetOf(row: SheetRow): Timesheet {
  const { _id, ...rest } = row;
  return { ...rest, id: _id };
}
function duplicate(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 11000
  );
}
export class MongooseTimeTrackingRepository extends TimeTrackingRepository {
  private readonly entryModel: Model<EntryRow>;
  private readonly sheetModel: Model<SheetRow>;
  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    super();
    this.entryModel =
      (connection.models.TimeTrackingEntry as Model<EntryRow>) ??
      connection.model<EntryRow>('TimeTrackingEntry', entrySchema);
    this.sheetModel =
      (connection.models.TimeTrackingSheet as Model<SheetRow>) ??
      connection.model<SheetRow>('TimeTrackingSheet', sheetSchema);
  }
  getEntryModel(): Model<EntryRow> {
    return this.entryModel;
  }
  getSheetModel(): Model<SheetRow> {
    return this.sheetModel;
  }
  // See MongoProjectRepository.ensureIndexes: init() is a no-op when autoIndex is off.
  async ensureIndexes(): Promise<void> {
    await Promise.all([
      this.entryModel.createIndexes(),
      this.sheetModel.createIndexes(),
    ]);
  }
  async entry(id: string, userId: string) {
    const row = await this.entryModel
      .findOne({ _id: id, userId })
      .lean()
      .exec();
    return row ? entryOf(row) : null;
  }
  async idempotentEntry(userId: string, key: string) {
    const row = await this.entryModel
      .findOne({ createdBy: userId, idempotencyKey: key })
      .lean()
      .exec();
    return row ? entryOf(row) : null;
  }
  async entries(filter: EntryFilter) {
    const rows = await this.entryModel
      .find({
        ...(filter.userId ? { userId: filter.userId } : {}),
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        workDate: { $gte: filter.from, $lte: filter.to },
      })
      .sort({ workDate: 1, _id: 1 })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return rows.map(entryOf);
  }
  async listMyEntries(
    userId: string,
    filter: MyEntryPageFilter,
  ): Promise<Page<TimeEntry>> {
    return paginate<TimeEntry, EntryRow>(this.entryModel, {
      spec: timeEntryListSpec,
      request: {
        sort: filter.sort,
        order: filter.order,
        limit: filter.limit,
        cursor: filter.cursor,
        anchor: filter.anchor,
      },
      baseScope: { userId },
      routeScope: { route: 'my-time-entries' },
      filter: { workDate: { $gte: filter.from, $lte: filter.to } },
      map: entryOf,
    });
  }
  async listProjectEntries(
    projectId: string,
    filter: ProjectEntryPageFilter,
  ): Promise<Page<TimeEntry>> {
    return paginate<TimeEntry, EntryRow>(this.entryModel, {
      spec: timeEntryListSpec,
      request: {
        sort: filter.sort,
        order: filter.order,
        limit: filter.limit,
        cursor: filter.cursor,
        anchor: filter.anchor,
      },
      baseScope: { projectId },
      routeScope: { route: 'project-time-entries', projectId },
      filter: {
        ...(filter.userId ? { userId: filter.userId } : {}),
        workDate: { $gte: filter.from, $lte: filter.to },
      },
      map: entryOf,
    });
  }
  async createEntry(entry: TimeEntry) {
    const { id, ...rest } = entry;
    try {
      await this.entryModel.create({ _id: id, ...rest });
      return entry;
    } catch (error) {
      if (duplicate(error) && entry.idempotencyKey) {
        const existing = await this.idempotentEntry(
          entry.createdBy,
          entry.idempotencyKey,
        );
        if (existing) return existing;
      }
      throw error;
    }
  }
  async updateEntry(entry: TimeEntry) {
    const { id, ...rest } = entry;
    const result = await this.entryModel
      .replaceOne({ _id: id, userId: entry.userId }, { _id: id, ...rest })
      .exec();
    if (!result.matchedCount) fail('TIME_ENTRY_NOT_FOUND');
  }
  async deleteEntry(id: string, userId: string) {
    const result = await this.entryModel.deleteOne({ _id: id, userId }).exec();
    if (!result.deletedCount) fail('TIME_ENTRY_NOT_FOUND');
  }
  async sheetForWeek(userId: string, weekStart: string) {
    const row = await this.sheetModel
      .findOne({ userId, weekStart })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return row ? sheetOf(row) : null;
  }
  async sheet(id: string) {
    const row = await this.sheetModel
      .findById(id)
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return row ? sheetOf(row) : null;
  }
  async sheets(filter: SheetFilter): Promise<Page<Timesheet>> {
    const userFilter: Record<string, unknown> = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.weekStart ? { weekStart: filter.weekStart } : {}),
      ...(filter.userId ? { userId: filter.userId } : {}),
    };
    return paginate<Timesheet, SheetRow>(this.sheetModel, {
      spec: timesheetListSpec,
      request: {
        sort: filter.sort,
        order: filter.order,
        limit: filter.limit,
        cursor: filter.cursor,
        anchor: filter.anchor,
      },
      filter: userFilter,
      map: sheetOf,
    });
  }
  async saveSheet(sheet: Timesheet, expectedVersion: number) {
    const { id, ...rest } = sheet;
    const session = this.uow?.currentSession();
    if (expectedVersion === 0) {
      try {
        await this.sheetModel.create(
          [{ _id: id, ...rest }],
          session ? { session } : undefined,
        );
      } catch (error) {
        if (duplicate(error)) fail('CONCURRENT_UPDATE');
        throw error;
      }
    } else {
      const result = await this.sheetModel
        .replaceOne(
          { _id: id, version: expectedVersion },
          { _id: id, ...rest },
          session ? { session } : undefined,
        )
        .exec();
      if (!result.matchedCount) fail('CONCURRENT_UPDATE');
    }
  }
}
