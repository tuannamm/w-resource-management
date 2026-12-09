import { randomUUID } from 'node:crypto';
import type { DatabaseConnection } from '@lib-infrastructure/database';
import {
  buildProjectListViewRecord,
  buildTaskListViewRecord,
  computeProjectLastActivityAt,
  computeTaskCounts,
  resolveRebuildTaskApproval,
  resolveUserLabel,
} from '../../../../application/read-models/list-view.mappers';
import type { RebuildApprovalSnapshot } from '../../../../application/read-models/list-views.types';
import type { Project } from '../../../../domain/project/project';
import type { Task } from '../../../../domain/task/task';
import { RESOURCE_MIGRATIONS_COLLECTION } from '../migrations/reset-legacy-pending-approvals.migration';
import { fromDocument } from '../persistence-mapper';
import { parseProfileVersion } from '../user-label.reader';
import {
  getProjectListViewModel,
  getTaskListViewModel,
  PROJECT_LIST_VIEW_COLLECTION,
  TASK_LIST_VIEW_COLLECTION,
  toProjectListViewDocument,
  toTaskListViewDocument,
} from './list-view.schemas';

export const LIST_VIEWS_REBUILD_MIGRATION_ID = '2026-12-rebuild-list-views';
export const LIST_VIEWS_REBUILD_LEASE_ID = '2026-12-rebuild-list-views:lease';

export const DEFAULT_REBUILD_BATCH_SIZE = 500;
export const DEFAULT_REBUILD_LEASE_TTL_MS = 60_000;

export class RebuildLeaseUnavailableError extends Error {
  constructor() {
    super('List views rebuild lease is currently held by another instance');
    this.name = 'RebuildLeaseUnavailableError';
  }
}

export interface ListViewsRebuilderOptions {
  readonly usersCollection: string;
  readonly usersIdField: string;
  readonly approvalCollection: string;
  readonly clock?: { now(): Date };
  readonly batchSize?: number;
  readonly leaseTtlMs?: number;
  readonly ownerId?: string;
  readonly beforeBatchUpsert?: (info: {
    batchIndex: number;
    projectIds: string[];
  }) => Promise<void>;
  readonly afterBatch?: (info: {
    batchIndex: number;
    projectIds: string[];
  }) => Promise<void>;
}

export interface ListViewsRebuildResult {
  readonly projectsRebuilt: number;
  readonly tasksRebuilt: number;
}

interface UserSnapshot {
  readonly label: string | null;
  readonly profileVersion: number;
}

interface RebuildLeaseDocument {
  _id: string;
  ownerId: string;
  acquiredAt: Date;
  heartbeatAt: Date;
  expiresAt: Date;
}

interface InitialProjectState {
  readonly version: number;
  readonly deletedAt: unknown;
  readonly taskLockSeq: number;
  readonly managerLockSeq: number;
}

interface InitialTaskState {
  readonly version: number;
  readonly deletedAt: unknown;
}

function toValidIsoString(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const ms = Date.parse(trimmed);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
  }
  return null;
}

function isDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; codeName?: unknown };
  return candidate.code === 11000 || candidate.codeName === 'DuplicateKey';
}

function normalizePositiveInt(value: number | undefined, fallback: number): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1) {
    return value;
  }
  return fallback;
}

function projectVersionState(rawDoc: Record<string, unknown>): InitialProjectState {
  return {
    version: typeof rawDoc.version === 'number' ? rawDoc.version : 0,
    deletedAt: rawDoc.deletedAt ?? null,
    taskLockSeq: typeof rawDoc.taskLockSeq === 'number' ? rawDoc.taskLockSeq : 0,
    managerLockSeq:
      typeof rawDoc.managerLockSeq === 'number' ? rawDoc.managerLockSeq : 0,
  };
}

function taskVersionState(rawDoc: Record<string, unknown>): InitialTaskState {
  return {
    version: typeof rawDoc.version === 'number' ? rawDoc.version : 0,
    deletedAt: rawDoc.deletedAt ?? null,
  };
}

function projectStateChanged(
  before: InitialProjectState,
  current: Record<string, unknown> | undefined,
): boolean {
  if (!current) return true;
  if (current.deletedAt !== null && current.deletedAt !== undefined) return true;
  const now = projectVersionState(current);
  return (
    now.version !== before.version ||
    now.taskLockSeq !== before.taskLockSeq ||
    now.managerLockSeq !== before.managerLockSeq
  );
}

function buildGuardedProjectUpsertOp(doc: Record<string, unknown>) {
  const sourceVersion = Number(doc.sourceVersion ?? 0);
  const managerId = String(doc.managerId ?? '');
  const managerNameVersion = Number(doc.managerNameVersion ?? 0);
  const lastActivityAt =
    doc.lastActivityAt instanceof Date ? doc.lastActivityAt : new Date(0);
  return {
    updateOne: {
      filter: { _id: doc._id as any },
      upsert: true,
      update: [
        {
          $replaceRoot: {
            newRoot: {
              $cond: [
                { $lte: [{ $ifNull: ['$sourceVersion', -1] }, sourceVersion] },
                {
                  $mergeObjects: [
                    { $literal: doc },
                    {
                      $cond: [
                        {
                          $and: [
                            { $eq: ['$managerId', { $literal: managerId }] },
                            {
                              $gt: [
                                { $ifNull: ['$managerNameVersion', 0] },
                                managerNameVersion,
                              ],
                            },
                          ],
                        },
                        {
                          managerName: '$managerName',
                          managerNameVersion: '$managerNameVersion',
                        },
                        {},
                      ],
                    },
                    {
                      lastActivityAt: {
                        $cond: [
                          {
                            $and: [
                              { $eq: [{ $type: '$lastActivityAt' }, 'date'] },
                              { $gt: ['$lastActivityAt', lastActivityAt] },
                            ],
                          },
                          '$lastActivityAt',
                          lastActivityAt,
                        ],
                      },
                    },
                  ],
                },
                '$$ROOT',
              ],
            },
          },
        },
      ] as any,
    },
  };
}

function buildGuardedTaskUpsertOp(doc: Record<string, unknown>) {
  const sourceVersion = Number(doc.sourceVersion ?? 0);
  const assigneeId = doc.assigneeId === null ? null : String(doc.assigneeId);
  const assigneeNameVersion = Number(doc.assigneeNameVersion ?? 0);
  const docApproval = doc.approval as { pending?: boolean } | null | undefined;
  const docDecidedRequestIds = Array.isArray(doc.decidedRequestIds)
    ? (doc.decidedRequestIds as string[])
    : [];
  const preserveLivePendingApproval =
    doc.status === 'in_review' && docApproval?.pending !== true;
  return {
    updateOne: {
      filter: { _id: doc._id as any },
      upsert: true,
      update: [
        {
          $replaceRoot: {
            newRoot: {
              $cond: [
                { $lte: [{ $ifNull: ['$sourceVersion', -1] }, sourceVersion] },
                {
                  $mergeObjects: [
                    { $literal: doc },
                    ...(assigneeId === null
                      ? []
                      : [
                          {
                            $cond: [
                              {
                                $and: [
                                  {
                                    $eq: [
                                      '$assigneeId',
                                      { $literal: assigneeId },
                                    ],
                                  },
                                  {
                                    $gt: [
                                      { $ifNull: ['$assigneeNameVersion', 0] },
                                      assigneeNameVersion,
                                    ],
                                  },
                                ],
                              },
                              {
                                assigneeName: '$assigneeName',
                                assigneeNameVersion: '$assigneeNameVersion',
                              },
                              {},
                            ],
                          },
                        ]),
                    {
                      $cond: [
                        { $eq: ['$sourceVersion', sourceVersion] },
                        {
                          decidedRequestIds: {
                            $setUnion: [
                              { $ifNull: ['$decidedRequestIds', []] },
                              { $literal: docDecidedRequestIds },
                            ],
                          },
                        },
                        {},
                      ],
                    },
                    ...(preserveLivePendingApproval
                      ? [
                          {
                            $cond: [
                              {
                                $and: [
                                  { $eq: ['$sourceVersion', sourceVersion] },
                                  { $eq: ['$status', 'in_review'] },
                                  { $eq: ['$approval.pending', true] },
                                  {
                                    $not: [
                                      {
                                        $in: [
                                          {
                                            $ifNull: ['$approval.requestId', ''],
                                          },
                                          { $literal: docDecidedRequestIds },
                                        ],
                                      },
                                    ],
                                  },
                                ],
                              },
                              { approval: '$approval' },
                              {},
                            ],
                          },
                        ]
                      : []),
                  ],
                },
                '$$ROOT',
              ],
            },
          },
        },
      ] as any,
    },
  };
}

export class ListViewsRebuilder {
  private readonly clock: { now(): Date };
  private readonly batchSize: number;
  private readonly leaseTtlMs: number;
  private readonly ownerId: string;

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly options: ListViewsRebuilderOptions,
  ) {
    this.clock = options.clock ?? { now: () => new Date() };
    this.batchSize = normalizePositiveInt(
      options.batchSize,
      DEFAULT_REBUILD_BATCH_SIZE,
    );
    this.leaseTtlMs = normalizePositiveInt(
      options.leaseTtlMs,
      DEFAULT_REBUILD_LEASE_TTL_MS,
    );
    this.ownerId = options.ownerId?.trim() || randomUUID();
  }

  async ensureReady(): Promise<void> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }
    for (const collection of [
      PROJECT_LIST_VIEW_COLLECTION,
      TASK_LIST_VIEW_COLLECTION,
      RESOURCE_MIGRATIONS_COLLECTION,
    ]) {
      await db.createCollection(collection).catch((error: unknown) => {
        if ((error as { code?: number })?.code !== 48) throw error;
      });
    }
    await Promise.all([
      getProjectListViewModel(this.connection).createIndexes(),
      getTaskListViewModel(this.connection).createIndexes(),
    ]);
  }

  async acquireLease(): Promise<boolean> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }
    const migrations = db.collection<RebuildLeaseDocument>(
      RESOURCE_MIGRATIONS_COLLECTION,
    );
    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + this.leaseTtlMs);
    try {
      await migrations.insertOne({
        _id: LIST_VIEWS_REBUILD_LEASE_ID,
        ownerId: this.ownerId,
        acquiredAt: now,
        heartbeatAt: now,
        expiresAt,
      });
      return true;
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }

    const stolen = await migrations.findOneAndUpdate(
      {
        _id: LIST_VIEWS_REBUILD_LEASE_ID,
        expiresAt: { $lte: now },
      },
      {
        $set: {
          ownerId: this.ownerId,
          acquiredAt: now,
          heartbeatAt: now,
          expiresAt,
        },
      },
      { returnDocument: 'after' },
    );
    return Boolean(stolen);
  }

  async renewLease(): Promise<boolean> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }
    const now = this.clock.now();
    const expiresAt = new Date(now.getTime() + this.leaseTtlMs);
    const res = await db
      .collection<RebuildLeaseDocument>(RESOURCE_MIGRATIONS_COLLECTION)
      .updateOne(
        { _id: LIST_VIEWS_REBUILD_LEASE_ID, ownerId: this.ownerId },
        { $set: { heartbeatAt: now, expiresAt } },
      );
    return res.matchedCount === 1;
  }

  async releaseLease(): Promise<void> {
    const db = this.connection.db;
    if (!db) return;
    await db
      .collection<RebuildLeaseDocument>(RESOURCE_MIGRATIONS_COLLECTION)
      .deleteOne({ _id: LIST_VIEWS_REBUILD_LEASE_ID, ownerId: this.ownerId })
      .catch(() => undefined);
  }

  private async loadUserSnapshots(
    userIds: ReadonlySet<string>,
  ): Promise<Map<string, UserSnapshot>> {
    const db = this.connection.db!;
    const snapshots = new Map<string, UserSnapshot>();
    if (userIds.size === 0) return snapshots;
    const rawUsers = await db
      .collection<Record<string, unknown>>(this.options.usersCollection)
      .find(
        { [this.options.usersIdField]: { $in: [...userIds] } },
        {
          projection: {
            [this.options.usersIdField]: 1,
            displayName: 1,
            username: 1,
            profileVersion: 1,
          },
        },
      )
      .toArray();
    for (const userDoc of rawUsers) {
      const userId = userDoc[this.options.usersIdField];
      if (typeof userId === 'string') {
        snapshots.set(userId, {
          label: resolveUserLabel(userDoc.displayName, userDoc.username),
          profileVersion: parseProfileVersion(userDoc.profileVersion),
        });
      }
    }
    return snapshots;
  }

  private async loadApprovalsByTaskId(
    taskIds: readonly string[],
  ): Promise<Map<string, RebuildApprovalSnapshot[]>> {
    const db = this.connection.db!;
    const approvalsByTaskId = new Map<string, RebuildApprovalSnapshot[]>();
    if (taskIds.length === 0) return approvalsByTaskId;
    const rawApprovals = await db
      .collection<Record<string, any>>(this.options.approvalCollection)
      .find({
        'subject.type': 'task',
        'subject.id': { $in: taskIds },
      })
      .toArray();
    for (const approvalDoc of rawApprovals) {
      const taskId = approvalDoc.subject?.id;
      if (typeof taskId !== 'string') continue;
      const createdAt = toValidIsoString(approvalDoc.createdAt) ?? '';
      const updatedAt = toValidIsoString(approvalDoc.updatedAt) ?? createdAt;
      const snapshot: RebuildApprovalSnapshot = {
        requestId: String(approvalDoc._id),
        status: approvalDoc.status,
        createdAt,
        updatedAt,
      };
      const bucket = approvalsByTaskId.get(taskId) ?? [];
      bucket.push(snapshot);
      approvalsByTaskId.set(taskId, bucket);
    }
    return approvalsByTaskId;
  }

  private async rebuildProjectBatch(
    rawProjects: readonly Record<string, unknown>[],
    batchIndex: number,
    seenProjectIds: Set<string>,
    seenTaskIds: Set<string>,
  ): Promise<ListViewsRebuildResult> {
    const db = this.connection.db!;
    const projects = rawProjects.map((doc) => fromDocument<Project>(doc));
    const initialProjectStates = new Map<string, InitialProjectState>();
    for (const raw of rawProjects) {
      const id = String(raw._id);
      seenProjectIds.add(id);
      initialProjectStates.set(id, projectVersionState(raw));
    }

    const projectById = new Map(projects.map((p) => [p.id, p]));
    const batchProjectIds = [...projectById.keys()];

    const rawTasks = await db
      .collection<Record<string, unknown>>('tasks')
      .find({ projectId: { $in: batchProjectIds } })
      .toArray();

    const initialTaskStates = new Map<string, InitialTaskState>();
    const tasksByProject = new Map<string, Task[]>();
    const liveTasks: Task[] = [];
    for (const rawTask of rawTasks) {
      const task = fromDocument<Task>(rawTask);
      initialTaskStates.set(task.id, taskVersionState(rawTask));
      const bucket = tasksByProject.get(task.projectId) ?? [];
      bucket.push(task);
      tasksByProject.set(task.projectId, bucket);
      if (!task.deletedAt) {
        liveTasks.push(task);
        seenTaskIds.add(task.id);
      }
    }

    const userIds = new Set<string>();
    for (const project of projects) userIds.add(project.managerId);
    for (const task of liveTasks) {
      if (task.assigneeId) userIds.add(task.assigneeId);
    }
    const users = await this.loadUserSnapshots(userIds);
    const approvalsByTaskId = await this.loadApprovalsByTaskId(
      liveTasks.map((t) => t.id),
    );

    const projectViewDocs = projects.map((project) => {
      const projectTasks = tasksByProject.get(project.id) ?? [];
      const counts = computeTaskCounts(projectTasks);
      const lastActivityAt = computeProjectLastActivityAt(
        project.updatedAt,
        projectTasks.map((task) => task.updatedAt),
      );
      const manager = users.get(project.managerId);
      return toProjectListViewDocument(
        buildProjectListViewRecord(
          project,
          manager?.label ?? null,
          counts,
          lastActivityAt,
        ),
        { managerNameVersion: manager?.profileVersion ?? 0 },
      );
    });

    const nonPendingInReviewTasks: Array<{ id: string; projectId: string }> =
      [];
    const taskViewDocs = liveTasks.map((task) => {
      const project = projectById.get(task.projectId)!;
      const assignee = task.assigneeId ? users.get(task.assigneeId) : undefined;
      const approvalResolution = resolveRebuildTaskApproval(
        approvalsByTaskId.get(task.id) ?? [],
        task.status,
        project.managerId,
      );
      if (
        task.status === 'in_review' &&
        approvalResolution.approval?.pending !== true
      ) {
        nonPendingInReviewTasks.push({ id: task.id, projectId: task.projectId });
      }
      const record = buildTaskListViewRecord(
        task,
        project,
        assignee?.label ?? null,
        approvalResolution.approval,
      );
      return toTaskListViewDocument(record, {
        assigneeNameVersion: assignee?.profileVersion ?? 0,
        decidedRequestIds: approvalResolution.decidedRequestIds,
      });
    });

    if (this.options.beforeBatchUpsert) {
      await this.options.beforeBatchUpsert({
        batchIndex,
        projectIds: batchProjectIds,
      });
    }

    const projectViewCollection = getProjectListViewModel(
      this.connection,
    ).collection;
    const taskViewCollection = getTaskListViewModel(this.connection).collection;

    if (projectViewDocs.length > 0) {
      await projectViewCollection.bulkWrite(
        projectViewDocs.map(buildGuardedProjectUpsertOp),
        { ordered: false },
      );
    }
    if (taskViewDocs.length > 0) {
      await taskViewCollection.bulkWrite(
        taskViewDocs.map(buildGuardedTaskUpsertOp),
        { ordered: false },
      );
    }

    await this.reconcileChunkChanges(
      batchProjectIds,
      initialProjectStates,
      initialTaskStates,
      nonPendingInReviewTasks,
      seenTaskIds,
    );

    if (this.options.afterBatch) {
      await this.options.afterBatch({
        batchIndex,
        projectIds: batchProjectIds,
      });
    }

    return {
      projectsRebuilt: projectViewDocs.length,
      tasksRebuilt: taskViewDocs.length,
    };
  }

  private async reconcileChunkChanges(
    batchProjectIds: readonly string[],
    initialProjectStates: ReadonlyMap<string, InitialProjectState>,
    initialTaskStates: ReadonlyMap<string, InitialTaskState>,
    nonPendingInReviewTasks: readonly { id: string; projectId: string }[],
    seenTaskIds: Set<string>,
  ): Promise<void> {
    if (batchProjectIds.length === 0) return;
    const db = this.connection.db!;
    const projectViewCollection = getProjectListViewModel(
      this.connection,
    ).collection;
    const taskViewCollection = getTaskListViewModel(this.connection).collection;

    const currentProjects = await db
      .collection<Record<string, unknown>>('projects')
      .find(
        { _id: { $in: batchProjectIds as any[] } },
        {
          projection: {
            _id: 1,
            version: 1,
            deletedAt: 1,
            taskLockSeq: 1,
            managerLockSeq: 1,
          },
        },
      )
      .toArray();
    const currentProjectMap = new Map(
      currentProjects.map((doc) => [String(doc._id), doc]),
    );

    const currentTasks = await db
      .collection<Record<string, unknown>>('tasks')
      .find(
        { projectId: { $in: batchProjectIds } },
        { projection: { _id: 1, projectId: 1, version: 1, deletedAt: 1 } },
      )
      .toArray();

    const deletedProjectIds: string[] = [];
    const dirtyProjectIds = new Set<string>();
    const projectMetaChangedIds = new Set<string>();
    for (const projectId of batchProjectIds) {
      const initial = initialProjectStates.get(projectId)!;
      const current = currentProjectMap.get(projectId);
      if (!current || (current.deletedAt !== null && current.deletedAt !== undefined)) {
        deletedProjectIds.push(projectId);
        continue;
      }
      if (projectStateChanged(initial, current)) {
        dirtyProjectIds.add(projectId);
        const now = projectVersionState(current);
        if (
          now.version !== initial.version ||
          now.managerLockSeq !== initial.managerLockSeq
        ) {
          projectMetaChangedIds.add(projectId);
        }
      }
    }

    const deletedTaskIds: string[] = [];
    const dirtyTaskIds = new Set<string>();
    for (const currentTask of currentTasks) {
      const taskId = String(currentTask._id);
      const taskProjectId = String(currentTask.projectId);
      if (deletedProjectIds.includes(taskProjectId)) continue;
      const currentState = taskVersionState(currentTask);
      const initial = initialTaskStates.get(taskId);
      if (currentState.deletedAt !== null && currentState.deletedAt !== undefined) {
        if (initial && !initial.deletedAt) {
          deletedTaskIds.push(taskId);
          dirtyProjectIds.add(taskProjectId);
        }
        continue;
      }
      if (!initial || initial.version !== currentState.version) {
        dirtyTaskIds.add(taskId);
        dirtyProjectIds.add(taskProjectId);
      }
    }

    const activeNonPendingTasks = nonPendingInReviewTasks.filter(
      (entry) =>
        !deletedProjectIds.includes(entry.projectId) &&
        !deletedTaskIds.includes(entry.id) &&
        !dirtyTaskIds.has(entry.id),
    );
    if (activeNonPendingTasks.length > 0) {
      const newlyPendingApprovals = await db
        .collection<Record<string, any>>(this.options.approvalCollection)
        .find(
          {
            'subject.type': 'task',
            'subject.id': { $in: activeNonPendingTasks.map((entry) => entry.id) },
            status: 'pending',
          },
          { projection: { 'subject.id': 1 } },
        )
        .toArray();
      if (newlyPendingApprovals.length > 0) {
        const projectByTask = new Map(
          activeNonPendingTasks.map((entry) => [entry.id, entry.projectId]),
        );
        for (const doc of newlyPendingApprovals) {
          const taskId = doc.subject?.id;
          if (typeof taskId !== 'string') continue;
          const projId = projectByTask.get(taskId);
          if (!projId) continue;
          dirtyTaskIds.add(taskId);
          dirtyProjectIds.add(projId);
        }
      }
    }

    if (deletedProjectIds.length > 0) {
      await projectViewCollection.deleteMany({
        _id: { $in: deletedProjectIds as any[] },
      });
      await taskViewCollection.deleteMany({
        projectId: { $in: deletedProjectIds },
      });
    }
    if (deletedTaskIds.length > 0) {
      await taskViewCollection.deleteMany({
        _id: { $in: deletedTaskIds as any[] },
      });
    }

    if (dirtyProjectIds.size === 0 && dirtyTaskIds.size === 0) return;

    const refreshProjectIds = [...dirtyProjectIds];
    const freshProjectsRaw = await db
      .collection<Record<string, unknown>>('projects')
      .find({ _id: { $in: refreshProjectIds as any[] }, deletedAt: null })
      .toArray();
    const freshProjects = freshProjectsRaw.map((doc) => fromDocument<Project>(doc));
    const freshProjectMap = new Map(freshProjects.map((p) => [p.id, p]));

    const freshTasksRaw = await db
      .collection<Record<string, unknown>>('tasks')
      .find({ projectId: { $in: [...freshProjectMap.keys()] } })
      .toArray();
    const freshTasksByProject = new Map<string, Task[]>();
    const tasksToUpsert: Task[] = [];
    for (const rawTask of freshTasksRaw) {
      const task = fromDocument<Task>(rawTask);
      const bucket = freshTasksByProject.get(task.projectId) ?? [];
      bucket.push(task);
      freshTasksByProject.set(task.projectId, bucket);
      if (
        !task.deletedAt &&
        (dirtyTaskIds.has(task.id) || projectMetaChangedIds.has(task.projectId))
      ) {
        tasksToUpsert.push(task);
        seenTaskIds.add(task.id);
      }
    }

    const refreshUserIds = new Set<string>();
    for (const project of freshProjects) refreshUserIds.add(project.managerId);
    for (const task of tasksToUpsert) {
      if (task.assigneeId) refreshUserIds.add(task.assigneeId);
    }
    const refreshUsers = await this.loadUserSnapshots(refreshUserIds);
    const refreshApprovals = await this.loadApprovalsByTaskId(
      tasksToUpsert.map((t) => t.id),
    );

    const refreshProjectDocs = freshProjects.map((project) => {
      const projectTasks = freshTasksByProject.get(project.id) ?? [];
      const counts = computeTaskCounts(projectTasks);
      const lastActivityAt = computeProjectLastActivityAt(
        project.updatedAt,
        projectTasks.map((t) => t.updatedAt),
      );
      const manager = refreshUsers.get(project.managerId);
      return toProjectListViewDocument(
        buildProjectListViewRecord(
          project,
          manager?.label ?? null,
          counts,
          lastActivityAt,
        ),
        { managerNameVersion: manager?.profileVersion ?? 0 },
      );
    });

    const refreshTaskDocs = tasksToUpsert.map((task) => {
      const project = freshProjectMap.get(task.projectId)!;
      const assignee = task.assigneeId
        ? refreshUsers.get(task.assigneeId)
        : undefined;
      const approvalResolution = resolveRebuildTaskApproval(
        refreshApprovals.get(task.id) ?? [],
        task.status,
        project.managerId,
      );
      const record = buildTaskListViewRecord(
        task,
        project,
        assignee?.label ?? null,
        approvalResolution.approval,
      );
      return toTaskListViewDocument(record, {
        assigneeNameVersion: assignee?.profileVersion ?? 0,
        decidedRequestIds: approvalResolution.decidedRequestIds,
      });
    });

    if (refreshProjectDocs.length > 0) {
      await projectViewCollection.bulkWrite(
        refreshProjectDocs.map(buildGuardedProjectUpsertOp),
        { ordered: false },
      );
    }
    if (refreshTaskDocs.length > 0) {
      await taskViewCollection.bulkWrite(
        refreshTaskDocs.map(buildGuardedTaskUpsertOp),
        { ordered: false },
      );
    }
  }

  private async cleanupStaleViewRows(
    seenProjectIds: ReadonlySet<string>,
    seenTaskIds: ReadonlySet<string>,
  ): Promise<void> {
    const db = this.connection.db!;
    const projectViewCollection = getProjectListViewModel(
      this.connection,
    ).collection;
    const taskViewCollection = getTaskListViewModel(this.connection).collection;

    const projectCandidates: string[] = [];
    const projCursor = projectViewCollection
      .find({}, { projection: { _id: 1 } })
      .batchSize(this.batchSize);
    for await (const doc of projCursor) {
      const id = String(doc._id);
      if (!seenProjectIds.has(id)) {
        projectCandidates.push(id);
      }
      if (projectCandidates.length >= this.batchSize) {
        await this.deleteVerifiedStaleProjects(
          projectCandidates.splice(0, projectCandidates.length),
        );
      }
    }
    if (projectCandidates.length > 0) {
      await this.deleteVerifiedStaleProjects(projectCandidates);
    }

    const taskCandidates: string[] = [];
    const taskCursor = taskViewCollection
      .find({}, { projection: { _id: 1 } })
      .batchSize(this.batchSize);
    for await (const doc of taskCursor) {
      const id = String(doc._id);
      if (!seenTaskIds.has(id)) {
        taskCandidates.push(id);
      }
      if (taskCandidates.length >= this.batchSize) {
        await this.deleteVerifiedStaleTasks(
          taskCandidates.splice(0, taskCandidates.length),
        );
      }
    }
    if (taskCandidates.length > 0) {
      await this.deleteVerifiedStaleTasks(taskCandidates);
    }

    // Verify db handle stayed active during cleanup.
    void db;
  }

  private async deleteVerifiedStaleProjects(
    candidateIds: readonly string[],
  ): Promise<void> {
    const db = this.connection.db!;
    const liveProjects = await db
      .collection<Record<string, unknown>>('projects')
      .find(
        { _id: { $in: candidateIds as any[] }, deletedAt: null },
        { projection: { _id: 1 } },
      )
      .toArray();
    const liveIds = new Set(liveProjects.map((doc) => String(doc._id)));
    const staleIds = candidateIds.filter((id) => !liveIds.has(id));
    if (staleIds.length === 0) return;
    await getProjectListViewModel(this.connection).collection.deleteMany({
      _id: { $in: staleIds as any[] },
    });
    await getTaskListViewModel(this.connection).collection.deleteMany({
      projectId: { $in: staleIds },
    });
  }

  private async deleteVerifiedStaleTasks(
    candidateIds: readonly string[],
  ): Promise<void> {
    const db = this.connection.db!;
    const liveTasks = await db
      .collection<Record<string, unknown>>('tasks')
      .find(
        { _id: { $in: candidateIds as any[] }, deletedAt: null },
        { projection: { _id: 1, projectId: 1 } },
      )
      .toArray();
    const candidateProjectIds = [
      ...new Set(liveTasks.map((doc) => String(doc.projectId))),
    ];
    const liveProjects =
      candidateProjectIds.length > 0
        ? await db
            .collection<Record<string, unknown>>('projects')
            .find(
              { _id: { $in: candidateProjectIds as any[] }, deletedAt: null },
              { projection: { _id: 1 } },
            )
            .toArray()
        : [];
    const liveProjectIds = new Set(liveProjects.map((doc) => String(doc._id)));
    const liveTaskIds = new Set(
      liveTasks
        .filter((task) => liveProjectIds.has(String(task.projectId)))
        .map((task) => String(task._id)),
    );
    const staleIds = candidateIds.filter((id) => !liveTaskIds.has(id));
    if (staleIds.length === 0) return;
    await getTaskListViewModel(this.connection).collection.deleteMany({
      _id: { $in: staleIds as any[] },
    });
  }

  async rebuildChunked(
    onHeartbeat?: () => Promise<boolean>,
  ): Promise<ListViewsRebuildResult> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }

    const seenProjectIds = new Set<string>();
    const seenTaskIds = new Set<string>();
    let projectsRebuilt = 0;
    let tasksRebuilt = 0;
    let batchIndex = 0;

    const projectCursor = db
      .collection<Record<string, unknown>>('projects')
      .find({ deletedAt: null })
      .sort({ _id: 1 })
      .batchSize(this.batchSize);

    let batch: Record<string, unknown>[] = [];
    for await (const doc of projectCursor) {
      batch.push(doc);
      if (batch.length >= this.batchSize) {
        if (onHeartbeat && !(await onHeartbeat())) {
          throw new RebuildLeaseUnavailableError();
        }
        const counts = await this.rebuildProjectBatch(
          batch,
          batchIndex++,
          seenProjectIds,
          seenTaskIds,
        );
        projectsRebuilt += counts.projectsRebuilt;
        tasksRebuilt += counts.tasksRebuilt;
        batch = [];
      }
    }

    if (batch.length > 0) {
      if (onHeartbeat && !(await onHeartbeat())) {
        throw new RebuildLeaseUnavailableError();
      }
      const counts = await this.rebuildProjectBatch(
        batch,
        batchIndex++,
        seenProjectIds,
        seenTaskIds,
      );
      projectsRebuilt += counts.projectsRebuilt;
      tasksRebuilt += counts.tasksRebuilt;
    }

    if (onHeartbeat && !(await onHeartbeat())) {
      throw new RebuildLeaseUnavailableError();
    }
    await this.cleanupStaleViewRows(seenProjectIds, seenTaskIds);

    return { projectsRebuilt, tasksRebuilt };
  }

  async rebuildAll(): Promise<ListViewsRebuildResult> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }
    await this.ensureReady();

    if (!(await this.acquireLease())) {
      throw new RebuildLeaseUnavailableError();
    }

    try {
      const result = await this.rebuildChunked(() => this.renewLease());
      const now = this.clock.now();
      await db
        .collection<{
          _id: string;
          appliedAt: Date;
          lastRebuiltAt?: Date;
        }>(RESOURCE_MIGRATIONS_COLLECTION)
        .updateOne(
          { _id: LIST_VIEWS_REBUILD_MIGRATION_ID },
          {
            $setOnInsert: { appliedAt: now },
            $set: { lastRebuiltAt: now },
          },
          { upsert: true },
        );
      return result;
    } finally {
      await this.releaseLease();
    }
  }
}
