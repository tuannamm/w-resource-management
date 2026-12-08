import { DomainError } from '../errors/domain-error';

export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done';

const NEXT: Record<TaskStatus, readonly TaskStatus[]> = {
  todo: ['in_progress'],
  in_progress: ['todo', 'in_review'],
  in_review: [],
  done: [],
};

/** Returns false for the explicitly allowed no-op; in_review and done cannot be transitioned manually. */
export function changeTaskStatus(from: TaskStatus, to: TaskStatus): boolean {
  if (from === to) return false;
  if (from === 'in_review') {
    throw new DomainError(
      'APPROVAL_PENDING',
      'Task is pending approval and cannot be transitioned manually',
      {
        from,
        to,
      },
    );
  }
  if (!NEXT[from].includes(to)) {
    throw new DomainError(
      'INVALID_TRANSITION',
      'Invalid task status transition',
      {
        from,
        to,
      },
    );
  }
  return true;
}
