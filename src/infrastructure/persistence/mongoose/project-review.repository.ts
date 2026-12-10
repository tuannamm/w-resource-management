import type { Connection } from 'mongoose';
import { paginate, type UnitOfWork } from '@lib-infrastructure/database';
import {
  ProjectReviewRepository,
  type ProjectReviewFilter,
} from '../../../application/ports/project-review.ports';
import type {
  Page,
  PageRequest,
} from '../../../application/ports/resource.ports';
import type { TimeEntry } from '../../../domain/time-tracking/time-tracking';
import type {
  Project,
  ProjectReadinessFacts,
} from '../../../domain/project/project';
import { TimeEntryPersistenceEntity } from './time-tracking/time-tracking-persistence.entity';
import { TimeEntryMapper, type EntryRow } from './persistence-mapper';
import { persistenceModel } from './persistence-model';
import { timeEntryListSpec } from '../../../bootstrap/list-specs';

export class MongoProjectReviewRepository extends ProjectReviewRepository {
  constructor(
    private readonly connection: Connection,
    private readonly uow: Pick<UnitOfWork, 'currentSession'>,
  ) {
    super();
  }
  private options() {
    return { session: this.uow.currentSession() };
  }
  private collection(name: string) {
    return this.connection.db!.collection<any>(name);
  }
  async readiness(project: Project): Promise<ProjectReadinessFacts> {
    const tasks = await this.collection('tasks')
      .find({ projectId: project.id, deletedAt: null }, this.options())
      .toArray();
    const entries = await this.entries(project.id);
    const sheets = await this.collection('timesheets')
      .find({ projectId: project.id }, this.options())
      .toArray();
    const views = await this.collection('task_list_view')
      .find({ projectId: project.id, 'approval.pending': true }, this.options())
      .toArray();
    const weeks: ProjectReadinessFacts['weeks'][number][] = [];
    for (const weekStart of new Set(
      entries
        .filter((e) => !e.deletedAt || e.pendingChange)
        .map((e) => e.weekStart),
    )) {
      const sheet = sheets.find((s) => s.weekStart === weekStart);
      // PS-D5: hours a reviewer added or moved are settled by the next project
      // approval, so on their own they do not require a timesheet round.
      const unreviewed = entries.some(
        (e) =>
          e.weekStart === weekStart &&
          !e.deletedAt &&
          !e.approval &&
          !e.addedBySm &&
          !e.editedBySm,
      );
      const open =
        sheet?.status === 'submitted' || sheet?.status === 'rejected';
      weeks.push({
        weekStart,
        status: open ? sheet.status : unreviewed ? 'draft' : 'approved',
      });
    }
    return {
      tasks: tasks.map((task) => ({
        id: task._id,
        key: `${project.key}-${task.number}`,
        status: task.status,
      })),
      weeks,
      pendingApprovals: [
        ...views.map((view) => ({
          subjectType: 'task',
          subjectId: view._id,
          requestId: view.approval.requestId,
        })),
        ...sheets
          .filter((sheet) => sheet.status === 'submitted')
          .map((sheet) => ({
            subjectType: 'timesheet',
            subjectId: sheet._id,
            requestId: sheet.currentApprovalRequestId,
          })),
      ],
    };
  }
  async entries(projectId: string) {
    const rows = await this.collection('time_entries')
      .find({ projectId }, this.options())
      .sort({ workDate: 1, _id: 1 })
      .toArray();
    return rows.map((row) => TimeEntryMapper.toDomain(row as EntryRow));
  }
  async pageEntries(
    projectId: string,
    page: PageRequest,
    filter: ProjectReviewFilter = {},
  ): Promise<Page<TimeEntry>> {
    return paginate(
      persistenceModel(this.connection, TimeEntryPersistenceEntity),
      {
        spec: timeEntryListSpec,
        request: page,
        baseScope: { projectId },
        routeScope: { route: 'project-review-entries', projectId },
        // Part of the cursor hash, so a cursor only continues the same filters.
        filter: {
          userId: filter.userId,
          taskId: filter.taskId,
          weekStart: filter.weekStart,
          deletedAt: filter.includeDeleted === false ? null : undefined,
        },
        map: (row: EntryRow) => TimeEntryMapper.toDomain(row),
      },
    );
  }
  async lockReview(projectId: string, round: number) {
    const result = await this.collection('projects').updateOne(
      {
        _id: projectId,
        deletedAt: null,
        status: 'submitted',
        reviewRound: round,
        reservationRequestId: null,
      },
      { $inc: { writeLockSeq: 1 } },
      this.options(),
    );
    return result.matchedCount === 1;
  }
  async bindRequest(projectId: string, round: number, requestId: string) {
    const result = await this.collection('projects').updateOne(
      {
        _id: projectId,
        deletedAt: null,
        status: 'submitted',
        reviewRound: round,
        decidedRequestIds: { $ne: requestId },
        $or: [
          { currentApprovalRequestId: null },
          { currentApprovalRequestId: requestId },
        ],
      },
      {
        $set: { currentApprovalRequestId: requestId },
        $inc: { writeLockSeq: 1 },
      },
      this.options(),
    );
    if (result.matchedCount === 1)
      await this.collection('project_list_view').updateOne(
        { _id: projectId, status: 'submitted', reviewRound: round },
        { $set: { currentApprovalRequestId: requestId } },
        this.options(),
      );
    return result.matchedCount === 1;
  }
  async attachReservation(projectId: string, round: number, requestId: string) {
    const result = await this.collection('projects').updateOne(
      {
        _id: projectId,
        deletedAt: null,
        status: 'submitted',
        reviewRound: round,
        currentApprovalRequestId: requestId,
        $or: [
          { reservationRequestId: null },
          { reservationRequestId: requestId },
        ],
      },
      { $set: { reservationRequestId: requestId }, $inc: { writeLockSeq: 1 } },
      this.options(),
    );
    return result.matchedCount === 1;
  }
}
