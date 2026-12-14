import type { Project } from '../../domain/project/project';
import type { Task } from '../../domain/task/task';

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

export interface ProjectTaskLockExpectation {
  readonly expectedVersion: number;
  readonly assigneeId?: string | null;
}

export interface ProjectRepository {
  find(id: string): Promise<Project | null>;
  findMany(ids: readonly string[]): Promise<Project[]>;
  findByIdempotency(actorId: string, key: string): Promise<Project | null>;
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
  findMany(ids: readonly string[]): Promise<Task[]>;
  findByIdempotency(actorId: string, key: string): Promise<Task | null>;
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
