import type { Project } from '../../domain/project/project';
import type { Task, TaskPriority } from '../../domain/task/task';
import type { TaskStatus } from '../../domain/task/task-status';

export type SortOrder = 'asc' | 'desc';

export interface PageRequest {
  sort?: string;
  order?: SortOrder;
  limit?: number;
  cursor?: string;
  anchor?: string;
}

export interface PageInfo {
  limit: number;
  hasNext: boolean;
  hasPrev: boolean;
  nextCursor: string | null;
  prevCursor: string | null;
}

export interface Page<T> {
  items: T[];
  pageInfo: PageInfo;
}

export interface ProjectFilter extends PageRequest {
  participantId?: string;
  status?: Project['status'];
  search?: string;
}

export type TaskListScope =
  { projectId: string } | { projectIds: string[]; assigneeId: string };

export interface TaskFilter extends PageRequest {
  scope: TaskListScope;
  status?: TaskStatus;
  assigneeId?: string;
  priority?: TaskPriority;
  search?: string;
}

export interface ProjectTaskLockExpectation {
  readonly expectedVersion: number;
  readonly assigneeId?: string | null;
}

export interface ProjectRepository {
  find(id: string): Promise<Project | null>;
  findByIdempotency(actorId: string, key: string): Promise<Project | null>;
  list(filter: ProjectFilter): Promise<Page<Project>>;
  create(project: Project): Promise<void>;
  save(project: Project, expectedVersion: number): Promise<boolean>;
  lockManager(projectId: string, expectedManagerId: string): Promise<boolean>;
  lockActiveForTask(
    projectId: string,
    expectation: ProjectTaskLockExpectation,
  ): Promise<boolean>;
  nextApprovalRevision(projectId: string): Promise<number>;
}
export interface TaskRepository {
  find(id: string): Promise<Task | null>;
  findByIdempotency(actorId: string, key: string): Promise<Task | null>;
  list(filter: TaskFilter): Promise<Page<Task>>;
  nextNumber(projectId: string): Promise<number>;
  create(task: Task): Promise<void>;
  save(task: Task, expectedVersion: number): Promise<boolean>;
  countOpen(projectId: string, assigneeId: string): Promise<number>;
  reassignOpen(
    projectId: string,
    assigneeId: string,
    newAssigneeId: string,
    now: string,
  ): Promise<number>;
}
export interface Clock {
  now(): string;
}
export interface IdGenerator {
  next(): string;
}
