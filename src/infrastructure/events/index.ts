import { ProjectManagerChangedEvent } from './project-manager-changed.event';
import { ProjectMemberAddedEvent } from './project-member-added.event';
import { TaskAssignedEvent } from './task-assigned.event';
import { TaskCompletedEvent } from './task-completed.event';
import { TaskReviewRequestedEvent } from './task-review-requested.event';
import { TimesheetSubmittedEvent } from './timesheet-submitted.event';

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
  TaskReviewRequestedData,
  TaskReviewRequestedEvent,
} from './task-review-requested.event';
export {
  MAX_TIMESHEET_USER_LABEL_LENGTH,
  TimesheetSubmittedData,
  TimesheetSubmittedEvent,
  timesheetSubjectLabel,
} from './timesheet-submitted.event';

export const RESOURCE_INTEGRATION_EVENTS = [
  TaskCompletedEvent,
  TimesheetSubmittedEvent,
  TaskReviewRequestedEvent,
  ProjectManagerChangedEvent,
  TaskAssignedEvent,
  ProjectMemberAddedEvent,
] as const;
