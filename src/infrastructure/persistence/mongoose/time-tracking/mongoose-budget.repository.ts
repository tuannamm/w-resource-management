import {
  BudgetReservationMapper,
  type ReservationRow,
} from '../persistence-mapper';
import { BudgetReservationPersistenceEntity } from './budget-reservation-persistence.entity';
import { persistenceModel } from '../persistence-model';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { type ClientSession, type Connection, type Model } from 'mongoose';
import {
  BudgetRepository,
  type ReserveOutcome,
} from '../../../../application/time-tracking/ports';
import type {
  BudgetReservation,
  BudgetSnapshot,
} from '../../../../domain/time-tracking/time-tracking';
import { PROJECT_LIST_VIEW_COLLECTION } from '../list-views/list-view.schemas';

interface ProjectBudgetRow {
  _id: string;
  budgetMinutes?: number | null;
  consumedMinutes?: number;
  reservedMinutes?: number;
  budgetSeq?: number;
}

/**
 * Budget counters live on the project document and every change is a single
 * conditional `$inc`, so concurrent reservations can never overshoot the
 * budget. All mutating methods must run inside a unit of work so the counter,
 * the reservation row and the list view move together.
 */
export class MongooseBudgetRepository extends BudgetRepository {
  private readonly model: Model<ReservationRow>;
  constructor(
    private readonly connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    super();
    this.model = persistenceModel(
      connection,
      BudgetReservationPersistenceEntity,
    );
  }
  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }
  private session() {
    return this.uow?.currentSession();
  }
  private requireSession() {
    const session = this.session();
    if (!session) throw new Error('Budget changes require a transaction');
    return session;
  }
  private projects() {
    return this.connection.db!.collection<ProjectBudgetRow>('projects');
  }
  private snapshotOf(row: ProjectBudgetRow): BudgetSnapshot {
    return {
      projectId: row._id,
      budgetMinutes: row.budgetMinutes ?? null,
      consumedMinutes: row.consumedMinutes ?? 0,
      reservedMinutes: row.reservedMinutes ?? 0,
    };
  }
  async snapshot(projectId: string) {
    const row = await this.projects().findOne(
      { _id: projectId, deletedAt: null } as never,
      { session: this.session() },
    );
    return row ? this.snapshotOf(row) : null;
  }
  async budgetFact(projectId: string) {
    const row = await this.projects().findOne({ _id: projectId } as never, {
      session: this.session(),
    });
    return row
      ? { ...this.snapshotOf(row), budgetSeq: row.budgetSeq ?? 0 }
      : null;
  }
  async reservation(requestId: string) {
    const row = await this.model
      .findById(requestId)
      .session(this.session() ?? null)
      .lean()
      .exec();
    return row ? BudgetReservationMapper.toDomain(row) : null;
  }
  private async syncView(projectId: string, session: ClientSession) {
    const row = await this.projects().findOne({ _id: projectId } as never, {
      session,
    });
    if (!row) return;
    await this.connection
      .db!.collection(PROJECT_LIST_VIEW_COLLECTION)
      .updateOne(
        { _id: projectId } as never,
        {
          $set: {
            consumedMinutes: row.consumedMinutes ?? 0,
            reservedMinutes: row.reservedMinutes ?? 0,
          },
        },
        { session },
      );
  }
  private async upsertReservation(
    reservation: BudgetReservation,
    session: ClientSession,
  ) {
    const { _id: requestId, ...rest } =
      BudgetReservationMapper.toPersistence(reservation);
    await this.model
      .replaceOne(
        { _id: requestId },
        { _id: requestId, ...rest },
        {
          upsert: true,
          session,
        },
      )
      .exec();
  }
  async reserve(reservation: BudgetReservation): Promise<ReserveOutcome> {
    const session = this.requireSession();
    const existing = await this.reservation(reservation.requestId);
    if (existing && existing.status !== 'released')
      return { ok: true, reservation: existing };
    const { minutes } = reservation;
    // Project.canReserve is enforced here by the conditional $expr/$inc,
    // rather than a sum-then-write that could overshoot under concurrent approvals.
    const result = await this.projects().updateOne(
      {
        _id: reservation.projectId,
        deletedAt: null,
        $expr: {
          $or: [
            { $eq: [{ $ifNull: ['$budgetMinutes', null] }, null] },
            {
              $lte: [
                {
                  $add: [
                    { $ifNull: ['$consumedMinutes', 0] },
                    { $ifNull: ['$reservedMinutes', 0] },
                    minutes,
                  ],
                },
                '$budgetMinutes',
              ],
            },
          ],
        },
      } as never,
      { $inc: { reservedMinutes: minutes, budgetSeq: 1 } },
      { session },
    );
    if (result.matchedCount !== 1) {
      const snapshot = await this.snapshot(reservation.projectId);
      if (!snapshot) throw new Error('Project missing while reserving budget');
      return { ok: false, snapshot };
    }
    await this.upsertReservation(reservation.hold(), session);
    await this.syncView(reservation.projectId, session);
    return { ok: true, reservation: reservation.hold() };
  }
  async recordGuard(reservation: BudgetReservation): Promise<void> {
    const session = this.requireSession();
    await this.upsertReservation(reservation.guard(), session);
  }
  private async settle(
    requestId: string,
    to: 'committed' | 'released',
  ): Promise<BudgetReservation | null> {
    const session = this.requireSession();
    // BudgetReservation.canSettle is enforced atomically by the status predicate,
    // so retries cannot consume or release the same held minutes twice.
    const row = await this.model
      .findOneAndUpdate(
        {
          _id: requestId,
          status: to === 'released' ? { $in: ['held', 'guarded'] } : 'held',
        },
        { $set: { status: to } },
        { returnDocument: 'before', session },
      )
      .lean()
      .exec();
    if (!row) return null;
    if (row.status === 'guarded')
      return BudgetReservationMapper.toDomain({ ...row, status: to });
    await this.projects().updateOne(
      { _id: row.projectId } as never,
      {
        $inc: {
          reservedMinutes: -row.minutes,
          budgetSeq: 1,
          ...(to === 'committed' ? { consumedMinutes: row.minutes } : {}),
        },
      },
      { session },
    );
    await this.syncView(row.projectId, session);
    return BudgetReservationMapper.toDomain({ ...row, status: to });
  }
  commit(requestId: string) {
    return this.settle(requestId, 'committed');
  }
  release(requestId: string) {
    return this.settle(requestId, 'released');
  }
  async commitWithoutHold(reservation: BudgetReservation) {
    const session = this.requireSession();
    await this.upsertReservation(reservation.commitWithoutHold(), session);
    await this.projects().updateOne(
      { _id: reservation.projectId } as never,
      [
        {
          $set: {
            budgetSeq: { $add: [{ $ifNull: ['$budgetSeq', 0] }, 1] },
            consumedMinutes: {
              $max: [
                0,
                {
                  $add: [
                    { $ifNull: ['$consumedMinutes', 0] },
                    reservation.minutes,
                  ],
                },
              ],
            },
          },
        },
      ],
      { session },
    );
    await this.syncView(reservation.projectId, session);
  }
  async heldForTimesheet(timesheetId: string) {
    const rows = await this.model
      .find({ timesheetId, status: 'held' })
      .session(this.session() ?? null)
      .lean()
      .exec();
    return rows.map(BudgetReservationMapper.toDomain);
  }
  async expiredHeld(now: Date, limit: number, skip = 0) {
    const rows = await this.model
      .find(
        { status: { $in: ['held', 'guarded'] }, expiresAt: { $lt: now } },
        { _id: 1 },
      )
      .sort({ expiresAt: 1, _id: 1 })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec();
    return rows.map((row) => row._id);
  }
}
