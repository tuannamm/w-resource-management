import {
  TimeEntryMapper,
  TimesheetMapper,
  type EntryRow,
  type SheetRow,
} from '../persistence-mapper';
import {
  TimeEntryPersistenceEntity,
  TimesheetPersistenceEntity,
} from './time-tracking-persistence.entity';
import { persistenceModel } from '../persistence-model';
import { paginate, type UnitOfWork } from '@lib-infrastructure/database';
import { type Connection, type Model } from 'mongoose';
import {
  fail,
  type TimeEntry,
  type Timesheet,
} from '../../../../domain/time-tracking/time-tracking';
import { projectNotActive } from '../../../../domain/project/project';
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
const BULK_BATCH = 1000;
export class MongooseTimeTrackingRepository extends TimeTrackingRepository {
  private readonly entryModel: Model<EntryRow>;
  private readonly sheetModel: Model<SheetRow>;
  constructor(
    private readonly connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    super();
    this.entryModel = persistenceModel(connection, TimeEntryPersistenceEntity);
    this.sheetModel = persistenceModel(connection, TimesheetPersistenceEntity);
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
  private async lockActiveProject(projectId: string): Promise<void> {
    const result = await this.connection
      .db!.collection<any>('projects')
      .updateOne(
        { _id: projectId, status: 'active', deletedAt: null },
        { $inc: { writeLockSeq: 1 } },
        { session: this.session() ?? undefined },
      );
    if (result.matchedCount === 1) return;
    const row = await this.connection
      .db!.collection<any>('projects')
      .findOne({ _id: projectId }, { session: this.session() ?? undefined });
    throw projectNotActive(row?.status);
  }
  async entry(id: string) {
    const row = await this.entryModel
      .findOne({ _id: id, deletedAt: null })
      .session(this.session())
      .lean()
      .exec();
    return row ? TimeEntryMapper.toDomain(row) : null;
  }
  async anyEntry(id: string) {
    const row = await this.entryModel
      .findById(id)
      .session(this.session())
      .lean()
      .exec();
    return row ? TimeEntryMapper.toDomain(row) : null;
  }
  async idempotentEntry(userId: string, key: string) {
    const row = await this.entryModel
      .findOne({ createdBy: userId, idempotencyKey: key, deletedAt: null })
      .session(this.session())
      .lean()
      .exec();
    return row ? TimeEntryMapper.toDomain(row) : null;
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
    return rows.map(TimeEntryMapper.toDomain);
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
      map: TimeEntryMapper.toDomain,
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
      map: TimeEntryMapper.toDomain,
    });
  }
  async createEntry(entry: TimeEntry) {
    const { _id: id, ...rest } = TimeEntryMapper.toPersistence(entry);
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
  private entryWrite(entry: TimeEntry, expectedVersion?: number) {
    const { _id: id, ...rest } = TimeEntryMapper.toPersistence(entry);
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
    return { id, filter, update };
  }
  override async updateEntries(
    updates: readonly { entry: TimeEntry; expectedVersion: number }[],
  ) {
    const session = this.session() ?? undefined;
    // Bounded commands stay within the connection's socket timeout.
    for (let i = 0; i < updates.length; i += BULK_BATCH) {
      const batch = updates.slice(i, i + BULK_BATCH);
      const result = await this.entryModel.bulkWrite(
        batch.map(({ entry, expectedVersion }) => {
          const { filter, update } = this.entryWrite(entry, expectedVersion);
          return { updateOne: { filter, update } };
        }),
        { session },
      );
      if (result.matchedCount !== batch.length) fail('CONCURRENT_UPDATE');
    }
  }
  async anyEntries(ids: readonly string[]) {
    const rows = await this.entryModel
      .find({ _id: { $in: ids } })
      .session(this.session())
      .lean()
      .exec();
    return rows.map(TimeEntryMapper.toDomain);
  }
  async updateEntry(entry: TimeEntry, expectedVersion?: number) {
    const session = this.session() ?? undefined;
    const { id, filter, update } = this.entryWrite(entry, expectedVersion);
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
  // The conditional guard write enforces the submitted-week invariant against concurrent member mutations.
  async lockWeekForMemberWrite(
    projectId: string,
    weekStart: string,
    now: Date,
    newSheetId: string,
  ) {
    await this.lockActiveProject(projectId);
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
    return row ? TimesheetMapper.toDomain(row) : null;
  }
  async sheet(id: string) {
    const row = await this.sheetModel
      .findById(id)
      .session(this.session())
      .lean()
      .exec();
    return row ? TimesheetMapper.toDomain(row) : null;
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
      map: TimesheetMapper.toDomain,
    });
  }
  async saveSheet(sheet: Timesheet, expectedVersion: number) {
    await this.lockActiveProject(sheet.projectId);
    await this.saveDecidedSheet(sheet, expectedVersion);
  }
  async saveDecidedSheet(sheet: Timesheet, expectedVersion: number) {
    const { _id: id, ...rest } = TimesheetMapper.toPersistence(sheet);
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
  // The conditional editSeq write serializes SM edits with reservation attachment.
  async lockSheetForEdit(sheetId: string) {
    const sheet = await this.sheet(sheetId);
    if (!sheet) fail('TIMESHEET_NOT_FOUND');
    await this.lockActiveProject(sheet.projectId);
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
  // Request and status predicates enforce round ownership atomically inside the reservation transaction.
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
