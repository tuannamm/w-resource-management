import type { Project } from '../../domain/project/project';
import type { Task, TaskPriority } from '../../domain/task/task';
import type { TaskStatus } from '../../domain/task/task-status';
import type { TypeKind } from '../../domain/type/type';
import type {
  ProjectListViewRecord,
  TaskListViewRecord,
} from '../read-models/list-views.types';
import type { Page, PageRequest } from './resource.ports';

export interface ProjectListViewFilter extends PageRequest {
  participantId?: string;
  status?: Project['status'];
  typeId?: string;
  search?: string;
}

export type TaskListViewScope =
  | { projectId: string; participantId?: string }
  | { assigneeId: string; participantId: string };

export interface TaskListViewFilter extends PageRequest {
  scope: TaskListViewScope;
  status?: TaskStatus;
  assigneeId?: string;
  priority?: TaskPriority;
  typeId?: string;
  search?: string;
}

export interface ProjectListViewReader {
  findById(projectId: string): Promise<ProjectListViewRecord | null>;
  list(filter: ProjectListViewFilter): Promise<Page<ProjectListViewRecord>>;
}

export interface TaskListViewReader {
  findById(taskId: string): Promise<TaskListViewRecord | null>;
  list(filter: TaskListViewFilter): Promise<Page<TaskListViewRecord>>;
}

export interface OpenTasksReassignedProjectionInput {
  projectId: string;
  previousAssigneeId: string;
  newAssigneeId: string;
  updatedAt: string;
}

export interface TaskApprovalDecisionProjectionInput {
  task: Task;
  previousStatus: TaskStatus;
  requestId: string;
}

export interface ApprovalRequestCreatedProjectionInput {
  requestId: string;
  subjectType: string;
  subjectId: string;
}

export interface UserProfileUpdatedProjectionInput {
  userId: string;
  displayName?: string;
  username: string;
  profileVersion: number;
}

export interface TypeChangedProjectionInput {
  kind: TypeKind;
  typeId: string;
  code: string;
  name: string;
  color: string;
  icon: string;
  active: boolean;
  entityVersion: number;
}

export interface ListViewProjector {
  onTypeChanged(input: TypeChangedProjectionInput): Promise<void>;
  onProjectCreated(project: Project): Promise<void>;
  onProjectUpdated(project: Project, previousName: string): Promise<void>;
  onProjectStatusChanged(project: Project): Promise<void>;
  onProjectDeleted(projectId: string): Promise<void>;
  onProjectManagerChanged(project: Project): Promise<void>;
  onProjectParticipantsChanged(project: Project): Promise<void>;
  onTaskCreated(task: Task, project: Project): Promise<void>;
  onTaskUpdated(task: Task): Promise<void>;
  onTaskStatusChanged(task: Task, previousStatus: TaskStatus): Promise<void>;
  onTaskAssigned(task: Task): Promise<void>;
  onOpenTasksReassigned(
    input: OpenTasksReassignedProjectionInput,
  ): Promise<void>;
  onTaskDeleted(task: Task): Promise<void>;
  onTaskApprovalDecisionApplied(
    input: TaskApprovalDecisionProjectionInput,
  ): Promise<void>;
  onApprovalRequestCreated(
    input: ApprovalRequestCreatedProjectionInput,
  ): Promise<void>;
  onUserProfileUpdated(
    input: UserProfileUpdatedProjectionInput,
  ): Promise<void>;
}

const noop = async (): Promise<void> => undefined;

export const noopListViewProjector: ListViewProjector = {
  onTypeChanged: noop,
  onProjectCreated: noop,
  onProjectUpdated: noop,
  onProjectStatusChanged: noop,
  onProjectDeleted: noop,
  onProjectManagerChanged: noop,
  onProjectParticipantsChanged: noop,
  onTaskCreated: noop,
  onTaskUpdated: noop,
  onTaskStatusChanged: noop,
  onTaskAssigned: noop,
  onOpenTasksReassigned: noop,
  onTaskDeleted: noop,
  onTaskApprovalDecisionApplied: noop,
  onApprovalRequestCreated: noop,
  onUserProfileUpdated: noop,
};
