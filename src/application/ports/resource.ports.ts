import type { Project } from '../../domain/project/project';
import type { Task, TaskPriority } from '../../domain/task/task';
import type { TaskStatus } from '../../domain/task/task-status';

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}
export interface PageInput {
  page: number;
  limit: number;
}
export interface ProjectFilter extends PageInput {
  participantId?: string;
  status?: Project['status'];
  search?: string;
}
export interface TaskFilter extends PageInput {
  projectId?: string;
  projectIds?: string[];
  status?: TaskStatus;
  assigneeId?: string;
  priority?: TaskPriority;
  search?: string;
}

export interface ProjectRepository {
  find(id: string): Promise<Project | null>;
  findByIdempotency(actorId: string, key: string): Promise<Project | null>;
  list(filter: ProjectFilter): Promise<Page<Project>>;
  create(project: Project): Promise<void>;
  save(project: Project, expectedVersion: number): Promise<boolean>;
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
