import { DomainError } from '../errors/domain-error';
import { changeTaskStatus, type TaskStatus } from './task-status';

const statuses: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'done'];
const allowed = new Set([
  'todo:in_progress',
  'in_progress:todo',
  'in_progress:in_review',
]);

describe('task status transitions', () => {
  it.each(
    statuses.flatMap((from) => statuses.map((to) => [from, to] as const)),
  )('%s -> %s follows the state machine', (from, to) => {
    if (from === to) expect(changeTaskStatus(from, to)).toBe(false);
    else if (allowed.has(`${from}:${to}`))
      expect(changeTaskStatus(from, to)).toBe(true);
    else {
      const expectedCode =
        from === 'in_review' ? 'APPROVAL_PENDING' : 'INVALID_TRANSITION';
      expect(() => changeTaskStatus(from, to)).toThrow(DomainError);
      try {
        changeTaskStatus(from, to);
      } catch (error) {
        expect(error).toMatchObject({
          code: expectedCode,
          details: { from, to },
        });
      }
    }
  });

  it.each<TaskStatus>(['todo', 'in_progress', 'done'])(
    'rejects manual transition in_review -> %s with APPROVAL_PENDING',
    (to) => {
      expect(() => changeTaskStatus('in_review', to)).toThrow(
        expect.objectContaining({
          code: 'APPROVAL_PENDING',
          details: { from: 'in_review', to },
        }),
      );
    },
  );

  it.each<TaskStatus>(['todo', 'in_progress', 'in_review'])(
    'rejects reopening done -> %s with INVALID_TRANSITION',
    (to) => {
      expect(() => changeTaskStatus('done', to)).toThrow(
        expect.objectContaining({
          code: 'INVALID_TRANSITION',
          details: { from: 'done', to },
        }),
      );
    },
  );
});
