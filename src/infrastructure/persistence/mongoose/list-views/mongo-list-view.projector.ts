import type { UnitOfWork } from '@lib-infrastructure/database';
import type { ClientSession, Connection, Model } from 'mongoose';
import type {
  ApprovalRequestCreatedProjectionInput,
  ListViewProjector,
  OpenTasksReassignedProjectionInput,
  TaskApprovalDecisionProjectionInput,
  TypeChangedProjectionInput,
  UserProfileUpdatedProjectionInput,
} from '../../../../application/ports/list-views.ports';
import {
  buildProjectListViewRecord,
  buildTaskListViewRecord,
  projectParticipantIds,
  resolveUserLabel,
} from '../../../../application/read-models/list-view.mappers';
import type { UserLabelReaderPort } from '../../../../application/time-tracking/ports';
import type { Project } from '../../../../domain/project/project';
import type { Task } from '../../../../domain/task/task';
import type { TaskStatus } from '../../../../domain/task/task-status';
import type { TypeKind } from '../../../../domain/type/type';
import {
  getProjectListViewModel,
  getTaskListViewModel,
  toDateValue,
  toProjectListViewDocument,
  toTaskListViewDocument,
} from './list-view.schemas';

function maxDateExpr(field: string, candidate: Date) {
  return {
    $cond: [
      {
        $or: [
          { $ne: [{ $type: `$${field}` }, 'date'] },
          { $lt: [`$${field}`, candidate] },
        ],
      },
      candidate,
      `$${field}`,
    ],
  };
}

function clampDecrementExpr(path: string) {
  return {
    $max: [0, { $subtract: [{ $ifNull: [`$${path}`, 0] }, 1] }],
  };
}

export class MongoListViewProjector implements ListViewProjector {
  private readonly db: NonNullable<Connection['db']>;
  private readonly projectViews: Model<any>;
  private readonly taskViews: Model<any>;
  private readonly projectsCollection: ReturnType<
    NonNullable<Connection['db']>['collection']
  > | null;

  constructor(
    connection: Connection,
    private readonly uow: Pick<UnitOfWork, 'currentSession'>,
    private readonly userLabels: Pick<UserLabelReaderPort, 'readLabelSnapshot'>,
  ) {
    this.db = connection.db!;
    this.projectViews = getProjectListViewModel(connection);
    this.taskViews = getTaskListViewModel(connection);
    this.projectsCollection = connection.db?.collection('projects') ?? null;
  }

  /** `typeId` and the snapshot the list rows show for it. */
  private async typeFields(kind: TypeKind, typeId: string | undefined) {
    const row = typeId
      ? await this.db
          .collection<{ _id: string } & Record<string, unknown>>(
            `${kind}_types`,
          )
          .findOne({ _id: typeId }, this.sessionOptions())
      : null;
    return {
      typeId: typeId ?? null,
      type: row
        ? {
            code: row.code,
            name: row.name,
            color: row.color,
            icon: row.icon,
            active: row.active,
            version: row.version,
          }
        : null,
    };
  }

  async onTypeChanged({
    kind,
    typeId,
    entityVersion,
    code,
    name,
    color,
    icon,
    active,
  }: TypeChangedProjectionInput): Promise<void> {
    const views = kind === 'project' ? this.projectViews : this.taskViews;
    await views.collection.updateMany(
      { typeId, 'type.version': { $lt: entityVersion } },
      {
        $set: {
          type: { code, name, color, icon, active, version: entityVersion },
        },
      },
      this.sessionOptions(),
    );
  }

  private sessionOptions(): { session: ClientSession } | undefined {
    const session = this.uow.currentSession();
    return session ? { session } : undefined;
  }

  private async touchProjectActivity(
    projectId: string,
    activityAt: Date,
  ): Promise<void> {
    await this.projectViews.collection.updateOne(
      { _id: projectId as any },
      [{ $set: { lastActivityAt: maxDateExpr('lastActivityAt', activityAt) } }],
      this.sessionOptions(),
    );
  }

  async onProjectCreated(project: Project): Promise<void> {
    const manager = await this.userLabels.readLabelSnapshot(project.managerId);
    const record = buildProjectListViewRecord(project, manager.label);
    await this.projectViews.collection.insertOne(
      {
        ...toProjectListViewDocument(record, {
          managerNameVersion: manager.profileVersion,
        }),
        ...(await this.typeFields('project', project.typeId)),
      } as any,
      this.sessionOptions(),
    );
  }

  async onProjectUpdated(
    project: Project,
    previousName: string,
  ): Promise<void> {
    const activityAt = toDateValue(project.updatedAt);
    const sessionOpt = this.sessionOptions();
    const type = await this.typeFields('project', project.typeId);
    const res = await this.projectViews.collection.updateOne(
      { _id: project.id as any, sourceVersion: { $lt: project.version } },
      [
        {
          $set: {
            typeId: type.typeId,
            type: { $literal: type.type },
            name: project.name,
            sourceVersion: project.version,
            lastActivityAt: maxDateExpr('lastActivityAt', activityAt),
          },
        },
      ],
      sessionOpt,
    );
    if (res.matchedCount === 1 && project.name !== previousName) {
      await this.taskViews.collection.updateMany(
        { projectId: project.id },
        { $set: { projectName: project.name } },
        sessionOpt,
      );
    }
  }

  async onProjectStatusChanged(project: Project): Promise<void> {
    const activityAt = toDateValue(project.updatedAt);
    await this.projectViews.collection.updateOne(
      { _id: project.id as any, sourceVersion: { $lt: project.version } },
      [
        {
          $set: {
            status: project.status,
            reviewRound: project.reviewRound,
            submittedAt: project.submittedAt
              ? toDateValue(project.submittedAt)
              : null,
            submittedBy: project.submittedBy ?? null,
            decision: { $literal: project.decision ?? null },
            statusBeforeArchive: project.statusBeforeArchive ?? null,
            currentApprovalRequestId: project.currentApprovalRequestId ?? null,
            sourceVersion: project.version,
            lastActivityAt: maxDateExpr('lastActivityAt', activityAt),
          },
        },
      ],
      this.sessionOptions(),
    );
  }

  async onProjectDeleted(projectId: string): Promise<void> {
    const sessionOpt = this.sessionOptions();
    await this.projectViews.collection.deleteOne(
      { _id: projectId as any },
      sessionOpt,
    );
    await this.taskViews.collection.deleteMany({ projectId }, sessionOpt);
  }

  async onProjectManagerChanged(project: Project): Promise<void> {
    const manager = await this.userLabels.readLabelSnapshot(project.managerId);
    const participantIds = projectParticipantIds(project);
    const activityAt = toDateValue(project.updatedAt);
    const sessionOpt = this.sessionOptions();
    const res = await this.projectViews.collection.updateOne(
      { _id: project.id as any, sourceVersion: { $lt: project.version } },
      [
        {
          $set: {
            managerId: project.managerId,
            managerName: manager.label,
            managerNameVersion: manager.profileVersion,
            memberCount: participantIds.length,
            participantIds,
            sourceVersion: project.version,
            lastActivityAt: maxDateExpr('lastActivityAt', activityAt),
          },
        },
      ],
      sessionOpt,
    );
    if (res.matchedCount === 1) {
      await this.taskViews.collection.updateMany(
        { projectId: project.id },
        [
          {
            $set: {
              participantIds,
              approval: {
                $cond: [
                  { $eq: ['$approval.pending', true] },
                  {
                    pending: true,
                    requestId: '$approval.requestId',
                    approverIds: [project.managerId],
                  },
                  '$approval',
                ],
              },
            },
          },
        ],
        sessionOpt,
      );
    }
  }

  async onProjectParticipantsChanged(project: Project): Promise<void> {
    const participantIds = projectParticipantIds(project);
    const activityAt = toDateValue(project.updatedAt);
    const sessionOpt = this.sessionOptions();
    const res = await this.projectViews.collection.updateOne(
      { _id: project.id as any, sourceVersion: { $lt: project.version } },
      [
        {
          $set: {
            memberCount: participantIds.length,
            participantIds,
            sourceVersion: project.version,
            lastActivityAt: maxDateExpr('lastActivityAt', activityAt),
          },
        },
      ],
      sessionOpt,
    );
    if (res.matchedCount === 1) {
      await this.taskViews.collection.updateMany(
        { projectId: project.id },
        { $set: { participantIds } },
        sessionOpt,
      );
    }
  }

  async onTaskCreated(task: Task, project: Project): Promise<void> {
    const assignee = task.assigneeId
      ? await this.userLabels.readLabelSnapshot(task.assigneeId)
      : { label: null, profileVersion: 0 };
    const record = buildTaskListViewRecord(task, project, assignee.label, null);
    const sessionOpt = this.sessionOptions();
    await this.taskViews.collection.insertOne(
      {
        ...toTaskListViewDocument(record, {
          assigneeNameVersion: assignee.profileVersion,
        }),
        ...(await this.typeFields('task', task.typeId)),
      } as any,
      sessionOpt,
    );
    const activityAt = toDateValue(task.updatedAt);
    const countPath = `taskCounts.${task.status}`;
    await this.projectViews.collection.updateOne(
      { _id: project.id as any },
      [
        {
          $set: {
            [countPath]: { $add: [{ $ifNull: [`$${countPath}`, 0] }, 1] },
            lastActivityAt: maxDateExpr('lastActivityAt', activityAt),
          },
        },
      ],
      sessionOpt,
    );
  }

  async onTaskUpdated(task: Task): Promise<void> {
    const updatedAt = toDateValue(task.updatedAt);
    const sessionOpt = this.sessionOptions();
    const res = await this.taskViews.collection.updateOne(
      { _id: task.id as any, sourceVersion: { $lt: task.version } },
      {
        $set: {
          ...(await this.typeFields('task', task.typeId)),
          title: task.title,
          priority: task.priority,
          dueDate: task.dueDate ?? null,
          updatedAt,
          sourceVersion: task.version,
        },
      },
      sessionOpt,
    );
    if (res.matchedCount === 1) {
      await this.touchProjectActivity(task.projectId, updatedAt);
    }
  }

  async onTaskStatusChanged(
    task: Task,
    previousStatus: TaskStatus,
  ): Promise<void> {
    const updatedAt = toDateValue(task.updatedAt);
    const sessionOpt = this.sessionOptions();
    const res = await this.taskViews.collection.updateOne(
      { _id: task.id as any, sourceVersion: { $lt: task.version } },
      {
        $set: {
          status: task.status,
          updatedAt,
          sourceVersion: task.version,
          ...(task.status === 'in_review' ? { approval: null } : {}),
        },
      },
      sessionOpt,
    );
    if (res.matchedCount === 1) {
      const prevPath = `taskCounts.${previousStatus}`;
      const nextPath = `taskCounts.${task.status}`;
      await this.projectViews.collection.updateOne(
        { _id: task.projectId as any },
        [
          {
            $set: {
              [prevPath]: clampDecrementExpr(prevPath),
              [nextPath]: { $add: [{ $ifNull: [`$${nextPath}`, 0] }, 1] },
              lastActivityAt: maxDateExpr('lastActivityAt', updatedAt),
            },
          },
        ],
        sessionOpt,
      );
    }
  }

  async onTaskAssigned(task: Task): Promise<void> {
    const assignee = task.assigneeId
      ? await this.userLabels.readLabelSnapshot(task.assigneeId)
      : { label: null, profileVersion: 0 };
    const updatedAt = toDateValue(task.updatedAt);
    const sessionOpt = this.sessionOptions();
    const res = await this.taskViews.collection.updateOne(
      { _id: task.id as any, sourceVersion: { $lt: task.version } },
      {
        $set: {
          assigneeId: task.assigneeId,
          assigneeName: assignee.label,
          assigneeNameVersion: assignee.profileVersion,
          updatedAt,
          sourceVersion: task.version,
        },
      },
      sessionOpt,
    );
    if (res.matchedCount === 1) {
      await this.touchProjectActivity(task.projectId, updatedAt);
    }
  }

  async onOpenTasksReassigned(
    input: OpenTasksReassignedProjectionInput,
  ): Promise<void> {
    const assignee = await this.userLabels.readLabelSnapshot(
      input.newAssigneeId,
    );
    const updatedAt = toDateValue(input.updatedAt);
    const sessionOpt = this.sessionOptions();
    const res = await this.taskViews.collection.updateMany(
      {
        projectId: input.projectId,
        assigneeId: input.previousAssigneeId,
        status: { $ne: 'done' },
      },
      {
        $set: {
          assigneeId: input.newAssigneeId,
          assigneeName: assignee.label,
          assigneeNameVersion: assignee.profileVersion,
          updatedAt,
        },
        $inc: { sourceVersion: 1 },
      },
      sessionOpt,
    );
    if (res.modifiedCount > 0) {
      await this.touchProjectActivity(input.projectId, updatedAt);
    }
  }

  async onTaskDeleted(task: Task): Promise<void> {
    const sessionOpt = this.sessionOptions();
    const res = await this.taskViews.collection.deleteOne(
      { _id: task.id as any },
      sessionOpt,
    );
    if (res.deletedCount === 1) {
      const statusPath = `taskCounts.${task.status}`;
      const activityAt = toDateValue(task.updatedAt);
      await this.projectViews.collection.updateOne(
        { _id: task.projectId as any },
        [
          {
            $set: {
              [statusPath]: clampDecrementExpr(statusPath),
              lastActivityAt: maxDateExpr('lastActivityAt', activityAt),
            },
          },
        ],
        sessionOpt,
      );
    }
  }

  async onTaskApprovalDecisionApplied(
    input: TaskApprovalDecisionProjectionInput,
  ): Promise<void> {
    const { task, previousStatus, requestId } = input;
    const updatedAt = toDateValue(task.updatedAt);
    const sessionOpt = this.sessionOptions();
    const res = await this.taskViews.collection.updateOne(
      {
        _id: task.id as any,
        sourceVersion: { $lt: task.version },
        decidedRequestIds: { $ne: requestId },
        $or: [
          { 'approval.pending': { $ne: true } },
          { 'approval.requestId': requestId },
        ],
      },
      [
        {
          $set: {
            status: task.status,
            updatedAt,
            sourceVersion: task.version,
            approval: {
              pending: false,
              requestId,
              approverIds: [],
            },
            decidedRequestIds: {
              $setUnion: [{ $ifNull: ['$decidedRequestIds', []] }, [requestId]],
            },
          },
        },
      ],
      sessionOpt,
    );
    if (res.matchedCount === 1) {
      const prevPath = `taskCounts.${previousStatus}`;
      const nextPath = `taskCounts.${task.status}`;
      await this.projectViews.collection.updateOne(
        { _id: task.projectId as any },
        [
          {
            $set: {
              [prevPath]: clampDecrementExpr(prevPath),
              [nextPath]: { $add: [{ $ifNull: [`$${nextPath}`, 0] }, 1] },
              lastActivityAt: maxDateExpr('lastActivityAt', updatedAt),
            },
          },
        ],
        sessionOpt,
      );
    }
  }

  private async resolveCurrentProjectManagerId(
    projectId: string,
  ): Promise<string | null> {
    const sessionOpt = this.sessionOptions();
    if (this.projectsCollection) {
      const sourceProject = await this.projectsCollection.findOne(
        { _id: projectId as any, deletedAt: null },
        { projection: { managerId: 1 }, ...sessionOpt },
      );
      return typeof sourceProject?.managerId === 'string'
        ? sourceProject.managerId
        : null;
    }
    const projectView = await this.projectViews.collection.findOne(
      { _id: projectId as any },
      { projection: { managerId: 1 }, ...sessionOpt },
    );
    return typeof projectView?.managerId === 'string'
      ? projectView.managerId
      : null;
  }

  async onApprovalRequestCreated(
    input: ApprovalRequestCreatedProjectionInput,
  ): Promise<void> {
    if (input.subjectType !== 'task') return;
    const sessionOpt = this.sessionOptions();
    const taskView = await this.taskViews.collection.findOne(
      { _id: input.subjectId as any },
      {
        projection: {
          projectId: 1,
          status: 1,
          approval: 1,
          decidedRequestIds: 1,
        },
        ...sessionOpt,
      },
    );
    if (
      !taskView ||
      taskView.status !== 'in_review' ||
      taskView.approval?.pending === true ||
      (Array.isArray(taskView.decidedRequestIds) &&
        taskView.decidedRequestIds.includes(input.requestId))
    ) {
      return;
    }

    const managerId = await this.resolveCurrentProjectManagerId(
      String(taskView.projectId),
    );
    if (!managerId) return;

    await this.taskViews.collection.updateOne(
      {
        _id: input.subjectId as any,
        status: 'in_review',
        'approval.pending': { $ne: true },
        decidedRequestIds: { $ne: input.requestId },
      },
      {
        $set: {
          approval: {
            pending: true,
            requestId: input.requestId,
            approverIds: [managerId],
          },
        },
      },
      sessionOpt,
    );
  }

  async onUserProfileUpdated(
    input: UserProfileUpdatedProjectionInput,
  ): Promise<void> {
    if (
      !Number.isSafeInteger(input.profileVersion) ||
      input.profileVersion < 1
    ) {
      return;
    }
    const label = resolveUserLabel(input.displayName, input.username);
    const sessionOpt = this.sessionOptions();

    await this.projectViews.collection.updateMany(
      {
        managerId: input.userId,
        $or: [
          { managerNameVersion: { $exists: false } },
          { managerNameVersion: null },
          { managerNameVersion: { $lt: input.profileVersion } },
        ],
      },
      {
        $set: {
          managerName: label,
          managerNameVersion: input.profileVersion,
        },
      },
      sessionOpt,
    );

    await this.taskViews.collection.updateMany(
      {
        assigneeId: input.userId,
        $or: [
          { assigneeNameVersion: { $exists: false } },
          { assigneeNameVersion: null },
          { assigneeNameVersion: { $lt: input.profileVersion } },
        ],
      },
      {
        $set: {
          assigneeName: label,
          assigneeNameVersion: input.profileVersion,
        },
      },
      sessionOpt,
    );
  }
}
