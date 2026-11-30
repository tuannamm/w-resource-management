import { DomainError } from '../errors/domain-error';
import { changeTaskStatus, type TaskStatus } from './task-status';

const statuses: TaskStatus[] = ['todo', 'in_progress', 'in_review', 'done'];
const allowed = new Set([
  'todo:in_progress',
  'in_progress:todo',
  'in_progress:in_review',
  'in_review:in_progress',
  'in_review:done',
  'done:in_progress',
]);

describe('task status transitions', () => {
  it.each(
    statuses.flatMap((from) => statuses.map((to) => [from, to] as const)),
  )('%s -> %s follows the state machine', (from, to) => {
    if (from === to) expect(changeTaskStatus(from, to, true)).toBe(false);
    else if (allowed.has(`${from}:${to}`))
      expect(changeTaskStatus(from, to, true)).toBe(true);
    else {
      expect(() => changeTaskStatus(from, to, true)).toThrow(DomainError);
      try {
        changeTaskStatus(from, to, true);
      } catch (error) {
        expect(error).toMatchObject({
          code: 'INVALID_TRANSITION',
          details: { from, to },
        });
      }
    }
  });

  it('only allows a manager to reopen a done task', () => {
    expect(() => changeTaskStatus('done', 'in_progress', false)).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN' }),
    );
  });
});
