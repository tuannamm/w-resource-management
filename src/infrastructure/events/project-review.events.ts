import {
  MAX_ACTIVITY_LABEL_LENGTH,
  RequestContext,
} from '@lib-infrastructure/core';
import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { PROJECT_REVIEW_SYSTEM_ACTOR } from '../../application/project-review/project-settlement.handler';
import {
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Min,
} from 'class-validator';
import type {
  ProjectReviewFact,
  ProjectReviewDecisionFact,
} from '../../application/ports/project-review.ports';
import {
  PROJECT_DECISION_REASON_CODES,
  type ProjectDecisionReasonCode,
} from '../../domain/project/project';

export class ProjectSubmittedData implements ProjectReviewFact {
  @IsString() @Matches(/\S/) projectId!: string;
  @IsString() @Matches(/\S/) projectName!: string;
  @IsString() @Matches(/\S/) managerId!: string;
  @IsString() @Matches(/\S/) submittedBy!: string;
  @IsInt() @Min(1) reviewRound!: number;
  @IsString() @Matches(/\S/) actor!: string;
}
/** The decision events also carry the full project row (see ProjectRowData). */
export class ProjectReviewRowData extends ProjectSubmittedData {
  @IsOptional() @IsString() typeId!: string | null;
  @IsString() @Matches(/\S/) key!: string;
  @IsString() @Matches(/\S/) status!: string;
  @IsArray() @IsString({ each: true }) memberIds!: string[];
  @IsOptional() @IsInt() budgetMinutes!: number | null;
  @IsOptional() @IsString() submittedAt!: string | null;
  @IsInt() @Min(1) entityVersion!: number;
}
export class ProjectApprovedData
  extends ProjectReviewRowData
  implements ProjectReviewDecisionFact
{
  @IsString() @Matches(/\S/) requestId!: string;
  @IsString() @Matches(/\S/) decidedBy!: string;
  @IsInt() settledMinutes!: number;
}
export class ProjectRejectedData
  extends ProjectReviewRowData
  implements ProjectReviewDecisionFact
{
  @IsString() @Matches(/\S/) requestId!: string;
  @IsString() @Matches(/\S/) decidedBy!: string;
  @IsString() @Matches(/\S/) reason!: string;
  @IsOptional()
  @IsIn(PROJECT_DECISION_REASON_CODES)
  reasonCode!: ProjectDecisionReasonCode | null;
}
export class ProjectReviewEntryChangedData extends ProjectSubmittedData {
  @IsString() @Matches(/\S/) entryId!: string;
  @IsIn(['added', 'updated', 'deleted']) operation!:
    'added' | 'updated' | 'deleted';
  @IsOptional() @IsObject() before!: Record<string, unknown> | null;
  @IsObject() after!: Record<string, unknown>;
}
const activity = (d: ProjectSubmittedData) => ({
  target: { type: 'project', id: d.projectId, label: d.projectName },
  scope: { projectId: d.projectId, label: d.projectName },
});

const hours = (entry: Record<string, unknown>) =>
  `${String(Number(entry.durationMinutes) / 60).replace('.', ',')} giờ`;
const day = (entry: Record<string, unknown>) =>
  String(entry.workDate).split('-').reverse().join('/');

/**
 * The activity log keeps only the target and scope of an event, so the target
 * label is the one place that can say what a reviewer changed.
 */
export function entryChangeSummary({
  operation,
  before,
  after,
}: ProjectReviewEntryChangedData): string {
  if (operation === 'added' || !before)
    return `Thêm ${hours(after)} ngày ${day(after)}`;
  if (operation === 'deleted')
    return `Xóa ${hours(before)} ngày ${day(before)}`;
  const changes = [
    before.durationMinutes !== after.durationMinutes &&
      `${hours(before)} → ${hours(after)}`,
    before.workDate !== after.workDate && `chuyển sang ngày ${day(after)}`,
    before.taskId !== after.taskId && 'đổi công việc',
    before.note !== after.note && 'đổi ghi chú',
    before.billable !== after.billable && 'đổi tính phí',
  ].filter(Boolean);
  return `Sửa giờ ngày ${day(before)}: ${changes.join(', ') || 'không đổi giá trị'}`;
}
const entryActivity = (d: ProjectReviewEntryChangedData) => ({
  ...activity(d),
  detail: {
    key: 'project.review_entry_changed',
    params: {
      operation: d.operation,
      projectName: d.projectName.slice(0, MAX_ACTIVITY_LABEL_LENGTH),
      workDate: String((d.before ?? d.after).workDate),
      workDateAfter: String(d.after.workDate),
      minutesBefore: d.before ? Number(d.before.durationMinutes) : null,
      minutesAfter: Number(d.after.durationMinutes),
      taskChanged: Boolean(d.before && d.before.taskId !== d.after.taskId),
      noteChanged: Boolean(d.before && d.before.note !== d.after.note),
      billableChanged: Boolean(
        d.before && d.before.billable !== d.after.billable,
      ),
    },
  },
  target: {
    type: 'project',
    id: d.projectId,
    label: `${entryChangeSummary(d)} · ${d.projectName}`.slice(
      0,
      MAX_ACTIVITY_LABEL_LENGTH,
    ),
  },
});
@IntegrationEvent({
  type: 'project',
  action: 'submitted',
  version: 1,
  data: ProjectReviewRowData,
  activity,
})
export class ProjectSubmittedEvent extends BaseEvent<ProjectReviewRowData> {}
@IntegrationEvent({
  type: 'project',
  action: 'review_approved',
  version: 1,
  data: ProjectApprovedData,
  activity,
})
export class ProjectReviewApprovedEvent extends BaseEvent<ProjectApprovedData> {}
@IntegrationEvent({
  type: 'project',
  action: 'review_rejected',
  version: 1,
  data: ProjectRejectedData,
  activity,
})
export class ProjectReviewRejectedEvent extends BaseEvent<ProjectRejectedData> {}
@IntegrationEvent({
  type: 'project',
  action: 'review_entry_changed',
  version: 1,
  data: ProjectReviewEntryChangedData,
  activity: entryActivity,
})
export class ProjectReviewEntryChangedEvent extends BaseEvent<ProjectReviewEntryChangedData> {}

/**
 * A rejection with a reasonCode was raised by this service, whatever context it
 * ran in. Publishing it as the system keeps the manager among the notification
 * recipients (the actor is excluded) and names the right actor in activity.
 */
export function projectRejectedEvent(
  data: ProjectRejectedData,
): ProjectReviewRejectedEvent {
  if (!data.reasonCode) return new ProjectReviewRejectedEvent(data);
  return RequestContext.run(
    {
      ...RequestContext.current(),
      actor: { type: 'system', id: PROJECT_REVIEW_SYSTEM_ACTOR },
    },
    () => new ProjectReviewRejectedEvent(data),
  );
}
