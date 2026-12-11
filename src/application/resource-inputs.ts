import type { TaskPriority } from '../domain/task/task';
export interface ProjectCreate {
  key: string;
  name: string;
  typeId: string;
  managerId: string;
  description?: string;
  startDate?: string;
  endDate?: string;
  /** Hour budget, whole quarter hours; immutable once the project exists. */
  budgetHours?: number;
}
export interface ProjectPatch {
  typeId?: string;
  name?: string;
  description?: string;
  startDate?: string;
  endDate?: string;
  version?: number;
}
export interface TaskCreate {
  typeId: string;
  title: string;
  description?: string;
  priority?: TaskPriority;
  assigneeId?: string;
  dueDate?: string;
  estimateMinutes?: number;
  labels?: string[];
}
export interface TaskPatch {
  typeId?: string;
  title?: string;
  description?: string;
  priority?: TaskPriority;
  dueDate?: string;
  estimateMinutes?: number;
  labels?: string[];
  version?: number;
}
