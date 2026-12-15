import { copyState } from '../snapshot';
import { DomainError } from '../errors/domain-error';
import { changeTaskStatus } from './task-status';
import type { TaskStatus } from './task-status';
import type { CustomFieldValues } from '../type/custom-fields';

export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface TaskState {
  id: string;
  projectId: string;
  /** Absent only on data created before types existed. */
  typeId?: string;
  /** Task-type schema version the custom fields were validated against; absent on old data. */
  schemaVersion?: number;
  customFields?: CustomFieldValues;
  number: number;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeId: string | null;
  reporterId: string;
  dueDate?: string;
  estimateMinutes?: number;
  labels: readonly string[];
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

export class Task {
  declare readonly id: string;
  declare readonly projectId: string;
  declare readonly typeId?: string;
  declare readonly schemaVersion?: number;
  declare readonly customFields?: CustomFieldValues;
  declare readonly number: number;
  declare readonly title: string;
  declare readonly description?: string;
  declare readonly status: TaskStatus;
  declare readonly priority: TaskPriority;
  declare readonly assigneeId: string | null;
  declare readonly reporterId: string;
  declare readonly dueDate?: string;
  declare readonly estimateMinutes?: number;
  declare readonly labels: readonly string[];
  declare readonly createdBy: string;
  declare readonly reviewedBy?: string;
  declare readonly reviewedAt?: string;
  declare readonly reviewNote?: string;
  declare readonly idempotencyKey?: string;
  declare readonly createdAt: string;
  declare readonly updatedAt: string;
  declare readonly version: number;
  declare readonly deletedAt: string | null;

  private constructor(state: TaskState) {
    Object.assign(this, copyState(state));
  }
  static reconstitute(state: TaskState): Task {
    return new Task(state);
  }
  static create(state: TaskState): Task {
    return new Task(state);
  }
  toSnapshot(): TaskState {
    return copyState({ ...this });
  }

  update(
    patch: Partial<
      Pick<
        TaskState,
        | 'title'
        | 'description'
        | 'priority'
        | 'dueDate'
        | 'estimateMinutes'
        | 'labels'
      >
    >,
  ): void {
    Object.assign(this, copyState(patch));
  }
  setCustomFields(customFields: CustomFieldValues): void {
    Object.assign(this, { customFields: copyState(customFields) });
  }
  changeStatus(status: TaskStatus): boolean {
    if (!changeTaskStatus(this.status, status)) return false;
    if (status === 'in_review') {
      Reflect.deleteProperty(this, 'reviewedBy');
      Reflect.deleteProperty(this, 'reviewedAt');
      Reflect.deleteProperty(this, 'reviewNote');
    }
    Object.assign(this, { status });
    return true;
  }
  assign(assigneeId: string | null): void {
    Object.assign(this, { assigneeId });
  }
  delete(now: string): void {
    Object.assign(this, { deletedAt: now });
  }
  applyDecision(
    decision: 'approved' | 'rejected' | 'changes_requested' | 'withdrawn',
    reviewedBy: string,
    reviewedAt: string,
    note?: string,
  ): void {
    if (this.status !== 'in_review')
      throw new DomainError(
        'INVALID_TRANSITION',
        'Invalid task status transition',
        {
          from: this.status,
          to: decision === 'approved' ? 'done' : 'in_progress',
        },
      );
    Object.assign(this, {
      status: decision === 'approved' ? 'done' : 'in_progress',
      reviewedBy,
      reviewedAt,
    });
    if (note !== undefined) Object.assign(this, { reviewNote: note });
    else Reflect.deleteProperty(this, 'reviewNote');
  }
  advanceVersion(now: string): void {
    Object.assign(this, { version: this.version + 1, updatedAt: now });
  }
}
