import type { Project } from '../../domain/project/project';
import type { TaskPriority } from '../../domain/task/task';
import type { TaskStatus } from '../../domain/task/task-status';
import type { TypeSummary } from '../../domain/type/type';

export interface ProjectTaskCounts {
  todo: number;
  in_progress: number;
  in_review: number;
  done: number;
}

export interface ProjectListViewRecord {
  type?: TypeSummary | null;
  id: string;
  name: string;
  key: string;
  status: Project['status'];
  reviewRound?: number;
  submittedAt?: string | null;
  submittedBy?: string | null;
  decision?: Project['decision'] | null;
  statusBeforeArchive?: Project['statusBeforeArchive'] | null;
  currentApprovalRequestId?: string | null;
  managerId: string;
  managerName: string | null;
  memberCount: number;
  participantIds: string[];
  taskCounts: ProjectTaskCounts;
  /** Hour budget in minutes; null when the project has no budget. */
  budgetMinutes: number | null;
  consumedMinutes: number;
  reservedMinutes: number;
  lastActivityAt: string;
  createdAt: string;
  sourceVersion: number;
}

export interface ProjectListItem {
  type: TypeSummary | null;
  id: string;
  name: string;
  key: string;
  status: Project['status'];
  reviewRound: number;
  submittedAt: string | null;
  submittedBy: string | null;
  decision:
    | (Omit<NonNullable<Project['decision']>, 'reasonCode'> & {
        reasonCode: NonNullable<Project['decision']>['reasonCode'] | null;
      })
    | null;
  statusBeforeArchive: Project['statusBeforeArchive'] | null;
  currentApprovalRequestId: string | null;
  managerId: string;
  managerName: string | null;
  memberCount: number;
  taskCounts: ProjectTaskCounts;
  budgetMinutes: number | null;
  consumedMinutes: number;
  reservedMinutes: number;
  lastActivityAt: string;
  createdAt: string;
  myRole: 'manager' | 'member' | null;
}

export interface TaskApprovalView {
  pending: boolean;
  approverIds: string[];
}

export interface TaskApprovalRecord extends TaskApprovalView {
  requestId?: string;
}

export interface TaskListViewRecord {
  type?: TypeSummary | null;
  id: string;
  projectId: string;
  projectKey: string;
  projectName: string;
  key: string;
  number: number;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  participantIds: string[];
  approval: TaskApprovalRecord | null;
  decidedRequestIds?: string[];
  updatedAt: string;
  createdAt: string;
  sourceVersion: number;
}

export interface TaskListItem {
  version: number;
  canChangeStatus: boolean;
  type: TypeSummary | null;
  id: string;
  projectId: string;
  projectKey: string;
  projectName: string;
  key: string;
  number: number;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  approval: TaskApprovalView | null;
  updatedAt: string;
  createdAt: string;
}
