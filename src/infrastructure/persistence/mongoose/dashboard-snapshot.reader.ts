import type { Connection } from 'mongoose';
import {
  DashboardSnapshotReader,
  type SnapshotKind,
  type SnapshotPage,
  type SnapshotWindow,
} from '../../../application/dashboard/snapshot';
import { ApplicationError } from '../../../application/errors/application-error';

type Row = Record<string, any> & { _id: string };

const encode = (key: string[]) =>
  Buffer.from(JSON.stringify(key)).toString('base64url');
function decode(cursor: string | undefined, length: number) {
  if (cursor === undefined) return undefined;
  try {
    const key: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString(),
    );
    // Only strings may reach the query.
    if (
      Array.isArray(key) &&
      key.length === length &&
      key.every((part) => typeof part === 'string')
    )
      return key as string[];
  } catch {
    // Reported below.
  }
  throw new ApplicationError('VALIDATION_ERROR', 'Invalid cursor');
}

const iso = (value: unknown) =>
  value instanceof Date ? value.toISOString() : (value ?? null);

const tombstone = (deletedAt: unknown) =>
  deletedAt ? { deleted: true, deletedAt: iso(deletedAt) } : { deleted: false };

const SOURCES: Record<
  Exclude<SnapshotKind, 'timeEntries'>,
  { collection: string; map: (row: Row) => object }
> = {
  projects: {
    collection: 'projects',
    map: (row) => ({
      projectId: row._id,
      typeId: row.typeId ?? null,
      projectName: row.name,
      key: row.key,
      status: row.status,
      managerId: row.managerId,
      memberIds: (row.members ?? []).map((member: Row) => member.userId),
      budgetMinutes: row.budgetMinutes ?? null,
      consumedMinutes: row.consumedMinutes ?? 0,
      reservedMinutes: row.reservedMinutes ?? 0,
      submittedAt: iso(row.submittedAt),
      entityVersion: row.version,
      budgetSeq: row.budgetSeq ?? 0,
      ...tombstone(row.deletedAt),
    }),
  },
  tasks: {
    collection: 'tasks',
    map: (row) => ({
      taskId: row._id,
      projectId: row.projectId,
      typeId: row.typeId ?? null,
      status: row.status,
      assigneeId: row.assigneeId ?? null,
      entityVersion: row.version,
      // Deleting a project leaves its task documents as they were. Projects
      // are only soft-deleted; updatedAt covers a document removed by hand.
      ...tombstone(
        row.deletedAt ??
          (row.project[0] ? row.project[0].deletedAt : row.updatedAt),
      ),
      projectStatus: row.project[0]?.status ?? null,
    }),
  },
  timesheets: {
    collection: 'timesheets',
    map: (row) => ({
      timesheetId: row._id,
      projectId: row.projectId,
      weekStart: row.weekStart,
      status: row.status,
      hasEntries: row.live.length > 0,
      entityVersion: row.version,
    }),
  },
};

export class MongoDashboardSnapshotReader extends DashboardSnapshotReader {
  constructor(private readonly connection: Connection) {
    super();
  }
  private collection(name: string) {
    return this.connection.db!.collection<Row>(name);
  }
  async page(
    kind: SnapshotKind,
    cursor: string | undefined,
    limit: number,
    window: SnapshotWindow,
  ): Promise<SnapshotPage> {
    if (kind === 'timeEntries') return this.timeEntries(cursor, limit, window);
    const source = SOURCES[kind];
    const after = decode(cursor, 1);
    const rows = await this.collection(source.collection)
      .aggregate<Row>([
        { $match: after ? { _id: { $gt: after[0] } } : {} },
        { $sort: { _id: 1 } },
        { $limit: limit + 1 },
        ...(kind === 'tasks'
          ? [
              {
                $lookup: {
                  from: 'projects',
                  localField: 'projectId',
                  foreignField: '_id',
                  pipeline: [{ $project: { status: 1, deletedAt: 1 } }],
                  as: 'project',
                },
              },
            ]
          : []),
        ...(kind === 'timesheets'
          ? [
              {
                $lookup: {
                  from: 'time_entries',
                  localField: 'projectId',
                  foreignField: 'projectId',
                  let: { week: '$weekStart' },
                  pipeline: [
                    {
                      $match: {
                        $expr: { $eq: ['$weekStart', '$$week'] },
                        deletedAt: null,
                      },
                    },
                    { $limit: 1 },
                    { $project: { _id: 1 } },
                  ],
                  as: 'live',
                },
              },
            ]
          : []),
      ])
      .toArray();
    const items = rows.slice(0, limit);
    return {
      items: items.map(source.map),
      nextCursor:
        rows.length > limit ? encode([items[items.length - 1]._id]) : null,
    };
  }
  /** Paged on the (workDate, _id) index so only the window is read. */
  private async timeEntries(
    cursor: string | undefined,
    limit: number,
    { from, to }: SnapshotWindow,
  ): Promise<SnapshotPage> {
    const after = decode(cursor, 2);
    const rows = await this.collection('time_entries')
      .find({
        workDate: {
          $gte: after && after[0] > from ? after[0] : from,
          $lte: to,
        },
        ...(after
          ? {
              $or: [
                { workDate: { $gt: after[0] } },
                { workDate: after[0], _id: { $gt: after[1] } },
              ],
            }
          : {}),
      })
      .sort({ workDate: 1, _id: 1 })
      .limit(limit + 1)
      .toArray();
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    return {
      items: items.map((row) => ({
        entryId: row._id,
        projectId: row.projectId,
        taskId: row.taskId,
        userId: row.userId,
        workDate: row.workDate,
        weekStart: row.weekStart,
        minutes: row.deletedAt ? 0 : row.durationMinutes,
        approvedMinutes: row.approval?.approvedMinutes ?? null,
        entityVersion: row.version ?? 1,
        ...tombstone(row.deletedAt),
      })),
      nextCursor:
        rows.length > limit ? encode([last.workDate, last._id]) : null,
    };
  }
}
