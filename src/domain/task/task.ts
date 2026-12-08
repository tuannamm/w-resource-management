import type { TaskStatus } from './task-status';

export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface Task {
  id: string;
  projectId: string;
  number: number;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeId: string | null;
  reporterId: string;
  dueDate?: string;
  estimateMinutes?: number;
  labels: string[];
  createdBy: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNote?: string;
  idempotencyKey?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  deletedAt: string | null;
}
