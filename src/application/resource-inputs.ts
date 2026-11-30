import type { TaskPriority } from '../domain/task/task';
export interface ProjectCreate {
  key: string;
  name: string;
  managerId: string;
  description?: string;
  startDate?: string;
  endDate?: string;
}
export interface ProjectPatch {
  name?: string;
  description?: string;
  startDate?: string;
  endDate?: string;
  version?: number;
}
export interface TaskCreate {
  title: string;
  description?: string;
  priority?: TaskPriority;
  assigneeId?: string;
  dueDate?: string;
  estimateMinutes?: number;
  labels?: string[];
}
export interface TaskPatch {
  title?: string;
  description?: string;
  priority?: TaskPriority;
  dueDate?: string;
  estimateMinutes?: number;
  labels?: string[];
  version?: number;
}
