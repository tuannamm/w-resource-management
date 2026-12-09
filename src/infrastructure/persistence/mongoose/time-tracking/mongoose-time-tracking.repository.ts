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
type SheetRow = Omit<Timesheet, 'id'> & { _id: string; editSeq?: number };

const entrySchema = new Schema<EntryRow>(
  {
    _id: String,
    userId: { type: String, required: true },
    projectId: String,
    taskId: { type: String, required: true },
    workDate: { type: String, required: true },
    weekStart: String,
    durationMinutes: Number,
    note: String,
    billable: Boolean,
    createdBy: String,
    idempotencyKey: String,
    createdAt: Date,
    updatedAt: Date,
    approval: {
      type: new Schema(
        { approvedAt: Date, approvedBy: String, approvedMinutes: Number },
        { _id: false },
      ),
      default: null,
    },
    original: {
      type: new Schema(
        { durationMinutes: Number, taskId: String, workDate: String },
        { _id: false },
      ),
      default: null,
    },
    addedBySm: { type: Boolean, default: false },
    editedBySm: { type: Boolean, default: false },
    pendingChange: { type: Boolean, default: false },
    deletedAt: Date,
    deletedBy: String,
    version: Number,
  },
  { collection: 'time_entries', versionKey: false },
);
entrySchema.index({ userId: 1, workDate: 1, _id: 1 });
entrySchema.index({ projectId: 1, workDate: 1, _id: 1 });
entrySchema.index({ projectId: 1, userId: 1, workDate: 1, _id: 1 });
entrySchema.index({ projectId: 1, weekStart: 1 });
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
    projectId: { type: String, required: true },
    weekStart: { type: String, required: true },
    status: String,
    round: { type: Number, default: 0 },
    includeApproved: { type: Boolean, default: false },
    roundEntryIds: { type: [String], default: undefined },
    submittedBy: String,
    submittedAt: Date,
    reviewedBy: String,
    reviewedAt: Date,
    reviewNote: String,
    currentApprovalRequestId: String,
    decidedRequestIds: { type: [String], default: undefined },
    reservationRequestId: String,
    editSeq: Number,
    createdAt: Date,
    updatedAt: Date,
    version: Number,
  },
  { collection: 'timesheets', versionKey: false },
);
sheetSchema.index({ projectId: 1, weekStart: 1 }, { unique: true });
sheetSchema.index({ projectId: 1, weekStart: 1, _id: 1 });
sheetSchema.index({ projectId: 1, status: 1, weekStart: 1, _id: 1 });

function entryOf(row: EntryRow): TimeEntry {
  const { _id, ...rest } = row;
  return { ...rest, id: _id };
}
function sheetOf(row: SheetRow): Timesheet {
  const { _id, editSeq: _editSeq, ...rest } = row;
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
function createWeekGuardConflictError(): Error {
  const error = new Error(
    'Project-week guard document changed concurrently',
  ) as Error & { errorLabels: string[] };
  error.name = 'TimesheetWeekLockConflictError';
  error.errorLabels = ['TransientTransactionError'];
  return error;
}
function entryVersionFilter(expectedVersion?: number): Record<string, unknown> {
  if (expectedVersion === undefined) return {};
  if (expectedVersion <= 1) {
    return {
      $or: [{ version: expectedVersion }, { version: { $exists: false } }],
    };
  }
  return { version: expectedVersion };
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
  private session() {
    return this.uow?.currentSession() ?? null;
  }
  async entry(id: string) {
    const row = await this.entryModel
      .findOne({ _id: id, deletedAt: null })
      .session(this.session())
      .lean()
      .exec();
    return row ? entryOf(row) : null;
  }
  async idempotentEntry(userId: string, key: string) {
    const row = await this.entryModel
      .findOne({ createdBy: userId, idempotencyKey: key, deletedAt: null })
      .session(this.session())
      .lean()
      .exec();
    return row ? entryOf(row) : null;
  }
  async entries(filter: EntryFilter) {
    const rows = await this.entryModel
      .find({
        ...(filter.userId ? { userId: filter.userId } : {}),
        ...(filter.projectId ? { projectId: filter.projectId } : {}),
        ...(filter.includeDeleted ? {} : { deletedAt: null }),
        workDate: { $gte: filter.from, $lte: filter.to },
      })
      .sort({ workDate: 1, _id: 1 })
      .session(this.session())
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
      baseScope: { userId, deletedAt: null },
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
      baseScope: { projectId, deletedAt: null },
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
    const session = this.uow?.currentSession();
    try {
      await this.entryModel.create(
        [{ _id: id, ...rest }],
        session ? { session } : undefined,
      );
      return entry;
    } catch (error) {
      if (duplicate(error) && entry.idempotencyKey && !session) {
        const existing = await this.idempotentEntry(
          entry.createdBy,
          entry.idempotencyKey,
        );
        if (existing) return existing;
      }
      throw error;
    }
  }
  async updateEntry(entry: TimeEntry, expectedVersion?: number) {
    const { id, ...rest } = entry;
    const session = this.session() ?? undefined;
    const filter: Record<string, unknown> = {
      _id: id,
      ...entryVersionFilter(expectedVersion),
    };
    const setFields: Record<string, unknown> = { ...rest };
    const unsetFields: Record<string, ''> = {};
    if (entry.note === undefined) {
      delete setFields.note;
      unsetFields.note = '';
    }
    if (entry.idempotencyKey === undefined) {
      delete setFields.idempotencyKey;
      unsetFields.idempotencyKey = '';
    }
    if (entry.deletedAt === undefined) delete setFields.deletedAt;
    if (entry.deletedBy === undefined) delete setFields.deletedBy;
    const update: Record<string, unknown> = { $set: setFields };
    if (Object.keys(unsetFields).length > 0) update.$unset = unsetFields;
    const result = await this.entryModel
      .updateOne(filter, update, { session })
      .exec();
    if (!result.matchedCount) {
      if (expectedVersion !== undefined) {
        const live = await this.entryModel
          .findOne({ _id: id, deletedAt: null }, { _id: 1 })
          .session(this.session())
          .lean()
          .exec();
        if (live) fail('CONCURRENT_UPDATE');
      }
      fail('TIME_ENTRY_NOT_FOUND');
    }
  }
  async deleteEntry(id: string, userId: string, expectedVersion?: number) {
    const session = this.session() ?? undefined;
    const unadjustedGuard = {
      approval: null,
      addedBySm: { $ne: true },
      editedBySm: { $ne: true },
    };
    const versionGuard = entryVersionFilter(expectedVersion);
    const filter: Record<string, unknown> = {
      _id: id,
      userId,
      deletedAt: null,
      ...(Object.keys(versionGuard).length > 0
        ? { $and: [unadjustedGuard, versionGuard] }
        : unadjustedGuard),
    };
    const result = await this.entryModel.deleteOne(filter, { session }).exec();
    if (!result.deletedCount) {
      if (expectedVersion !== undefined) {
        const live = await this.entryModel
          .findOne({ _id: id, userId, deletedAt: null }, { _id: 1 })
          .session(this.session())
          .lean()
          .exec();
        if (live) fail('CONCURRENT_UPDATE');
      }
      fail('TIME_ENTRY_NOT_FOUND');
    }
  }
  async lockWeekForMemberWrite(
    projectId: string,
    weekStart: string,
    now: Date,
    newSheetId: string,
  ) {
    const session = this.session() ?? undefined;
    const updated = await this.sheetModel
      .updateOne(
        {
          projectId,
          weekStart,
          status: { $in: ['draft', 'rejected', 'approved'] },
        },
        { $inc: { editSeq: 1 } },
        { session },
      )
      .exec();
    if (updated.matchedCount === 1) return;
    const existing = await this.sheetForWeek(projectId, weekStart);
    if (existing) {
      if (existing.status === 'submitted') fail('TIMESHEET_LOCKED');
      throw createWeekGuardConflictError();
    }
    try {
      await this.sheetModel.create(
        [
          {
            _id: newSheetId,
            projectId,
            weekStart,
            status: 'draft',
            editSeq: 1,
            version: 0,
            createdAt: now,
            updatedAt: now,
          },
        ],
        session ? { session } : undefined,
      );
    } catch (error) {
      if (duplicate(error)) throw createWeekGuardConflictError();
      throw error;
    }
  }
  async sheetForWeek(projectId: string, weekStart: string) {
    const row = await this.sheetModel
      .findOne({ projectId, weekStart })
      .session(this.session())
      .lean()
      .exec();
    return row ? sheetOf(row) : null;
  }
  async sheet(id: string) {
    const row = await this.sheetModel
      .findById(id)
      .session(this.session())
      .lean()
      .exec();
    return row ? sheetOf(row) : null;
  }
  async sheets(filter: SheetFilter): Promise<Page<Timesheet>> {
    return paginate<Timesheet, SheetRow>(this.sheetModel, {
      spec: timesheetListSpec,
      request: {
        sort: filter.sort,
        order: filter.order,
        limit: filter.limit,
        cursor: filter.cursor,
        anchor: filter.anchor,
      },
      baseScope: {
        projectId: filter.projectId,
        ...(filter.status === 'draft'
          ? { version: { $gt: 0 } }
          : !filter.status
            ? { status: { $ne: 'draft' } }
            : {}),
      },
      routeScope: { route: 'project-timesheets', projectId: filter.projectId },
      filter: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.weekStart ? { weekStart: filter.weekStart } : {}),
      },
      map: sheetOf,
    });
  }
  async saveSheet(sheet: Timesheet, expectedVersion: number) {
    const { id, ...rest } = sheet;
    const session = this.uow?.currentSession();
    if (expectedVersion === 0) {
      const upgraded = await this.sheetModel
        .replaceOne(
          { _id: id, version: 0 },
          { _id: id, ...rest },
          session ? { session } : undefined,
        )
        .exec();
      if (upgraded.matchedCount === 1) return;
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
  async attachApprovalRequest(sheetId: string, requestId: string) {
    const result = await this.sheetModel
      .updateOne(
        {
          _id: sheetId,
          status: 'submitted',
          decidedRequestIds: { $ne: requestId },
          $or: [
            { currentApprovalRequestId: { $exists: false } },
            { currentApprovalRequestId: null },
            { currentApprovalRequestId: requestId },
          ],
        },
        { $set: { currentApprovalRequestId: requestId } },
        { session: this.session() ?? undefined },
      )
      .exec();
    return result.matchedCount === 1;
  }
  async lockSheetForEdit(sheetId: string) {
    const result = await this.sheetModel
      .updateOne(
        {
          _id: sheetId,
          status: 'submitted',
          $or: [
            { reservationRequestId: { $exists: false } },
            { reservationRequestId: null },
          ],
        },
        { $inc: { editSeq: 1 } },
        { session: this.session() ?? undefined },
      )
      .exec();
    return result.matchedCount === 1;
  }
  async attachReservation(sheetId: string, requestId: string) {
    const result = await this.sheetModel
      .updateOne(
        {
          _id: sheetId,
          status: 'submitted',
          decidedRequestIds: { $ne: requestId },
          $and: [
            {
              $or: [
                { currentApprovalRequestId: { $exists: false } },
                { currentApprovalRequestId: null },
                { currentApprovalRequestId: requestId },
              ],
            },
            {
              $or: [
                { reservationRequestId: { $exists: false } },
                { reservationRequestId: null },
                { reservationRequestId: requestId },
              ],
            },
          ],
        },
        { $set: { reservationRequestId: requestId } },
        { session: this.session() ?? undefined },
      )
      .exec();
    return result.matchedCount === 1;
  }
  async clearReservation(sheetId: string, requestId: string) {
    await this.sheetModel
      .updateOne(
        { _id: sheetId, reservationRequestId: requestId },
        { $unset: { reservationRequestId: '' } },
        { session: this.session() ?? undefined },
      )
      .exec();
  }
}
