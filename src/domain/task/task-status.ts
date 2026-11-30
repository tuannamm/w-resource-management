import { DomainError } from '../errors/domain-error';

export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done';

const NEXT: Record<TaskStatus, readonly TaskStatus[]> = {
  todo: ['in_progress'],
  in_progress: ['todo', 'in_review'],
  in_review: ['in_progress', 'done'],
  done: ['in_progress'],
};

/** Returns false for the explicitly allowed no-op; reopening requires a manager. */
export function changeTaskStatus(
  from: TaskStatus,
  to: TaskStatus,
  canReopen: boolean,
): boolean {
  if (from === to) return false;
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
  if (from === 'done' && !canReopen) {
    throw new DomainError(
      'FORBIDDEN',
      'Only a project manager may reopen a task',
    );
  }
  return true;
}
