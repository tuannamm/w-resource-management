import {
  RestoreTaskAssigneesResultEvent,
  ChangeProjectManagerResultEvent,
  ReassignUserTasksResultEvent,
} from './resource-command-result.events';
import {
  TaskCommentAddedEvent,
  TaskCommentEditedEvent,
  TaskCommentDeletedEvent,
} from './task-comment.events';
import { ProjectManagerChangedEvent } from './project-manager-changed.event';
import { RESOURCE_FACT_EVENTS } from './resource-fact.events';
import { ProjectMemberAddedEvent } from './project-member-added.event';
import { TaskAssignedEvent } from './task-assigned.event';
import { TaskCompletedEvent } from './task-completed.event';
import { TaskDueSoonEvent } from './task-due-soon.event';
import { TaskReviewRequestedEvent } from './task-review-requested.event';
import { TimesheetSubmittedEvent } from './timesheet-submitted.event';
import {
  ProjectSubmittedEvent,
  ProjectReviewApprovedEvent,
  ProjectReviewRejectedEvent,
  ProjectReviewEntryChangedEvent,
} from './project-review.events';

export {
  ProjectManagerChangedData,
  ProjectManagerChangedEvent,
} from './project-manager-changed.event';
export {
  ProjectMemberAddedData,
  ProjectMemberAddedEvent,
} from './project-member-added.event';
export { TaskAssignedData, TaskAssignedEvent } from './task-assigned.event';
export { TaskCompletedData, TaskCompletedEvent } from './task-completed.event';
export {
  TaskDueSoonData,
  TaskDueSoonEvent,
  taskDueSoonEvent,
} from './task-due-soon.event';
export {
  TaskReviewRequestedData,
  TaskReviewRequestedEvent,
} from './task-review-requested.event';
export {
  TimesheetSubmittedData,
  TimesheetSubmittedEvent,
  timesheetSubjectLabel,
} from './timesheet-submitted.event';

export const RESOURCE_INTEGRATION_EVENTS = [
  RestoreTaskAssigneesResultEvent,
  ChangeProjectManagerResultEvent,
  ReassignUserTasksResultEvent,
  TaskCommentAddedEvent,
  TaskCommentEditedEvent,
  TaskCommentDeletedEvent,
  ProjectSubmittedEvent,
  ProjectReviewApprovedEvent,
  ProjectReviewRejectedEvent,
  ProjectReviewEntryChangedEvent,
  TaskCompletedEvent,
  TaskDueSoonEvent,
  TimesheetSubmittedEvent,
  TaskReviewRequestedEvent,
  ProjectManagerChangedEvent,
  TaskAssignedEvent,
  ProjectMemberAddedEvent,
  ...Object.values(RESOURCE_FACT_EVENTS),
] as const;
