import type {
  DueReminderRecord,
  DueSoonCandidateTask,
  DueSoonProjectInfo,
  DueSoonTaskReader,
  TaskDueReminderStore,
  TaskDueSoonPayload,
} from '../ports/due-reminder.ports';
import { ScanDueSoonTasksHandler } from './scan-due-soon-tasks.handler';

interface StoredTask {
  id: string;
  projectId: string;
  number: number;
  title: string;
  status: string;
  dueDate: string | null;
  assigneeId: string | null;
  deletedAt: string | null;
}

class InMemoryHarness {
  readonly tasks: StoredTask[] = [];
  readonly projects = new Map<string, DueSoonProjectInfo>();
  readonly reminders = new Map<string, DueReminderRecord>();
  readonly published: TaskDueSoonPayload[] = [];
  readonly events: string[] = [];
  readonly taskLocks: string[] = [];
  readonly projectLocks: string[] = [];
  private seq = 0;

  private mapTask(task: StoredTask): DueSoonCandidateTask {
    return {
      id: task.id,
      projectId: task.projectId,
      number: task.number,
      title: task.title,
      status: task.status,
      dueDate: task.dueDate,
      assigneeId: task.assigneeId,
      deletedAt: task.deletedAt,
      version: 1,
      updatedAt: '2026-12-15T00:00:00.000Z',
    };
  }

  readonly reader: DueSoonTaskReader = {
    findDueBatch: async (dueDate, limit, afterTaskId) => {
      return [...this.tasks]
        .filter(
          (task) =>
            task.deletedAt === null &&
            task.status !== 'done' &&
            task.dueDate === dueDate &&
            (afterTaskId === undefined || task.id > afterTaskId),
        )
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, limit)
        .map((task) => this.mapTask(task));
    },
    findTasksByIds: async (taskIds) => {
      const wanted = new Set(taskIds);
      return [...this.tasks]
        .filter((task) => wanted.has(task.id))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((task) => this.mapTask(task));
    },
    findProjectsByIds: async (projectIds) => {
      const result = new Map<string, DueSoonProjectInfo>();
      for (const projectId of projectIds) {
        const project = this.projects.get(projectId);
        if (project) {
          result.set(projectId, project);
        }
      }
      return result;
    },
    lockTaskForReminder: async (task) => {
      this.taskLocks.push(task.id);
      const current = this.tasks.find((t) => t.id === task.id);
      return Boolean(
        current &&
          current.deletedAt === null &&
          current.status === task.status &&
          current.dueDate === task.dueDate &&
          current.assigneeId === task.assigneeId,
      );
    },
    lockProjectForReminder: async (project) => {
      this.projectLocks.push(project.id);
      const current = this.projects.get(project.id);
      return Boolean(
        current &&
          current.deletedAt === null &&
          current.status === project.status &&
          current.managerId === project.managerId,
      );
    },
  };

  readonly store: TaskDueReminderStore = {
    recordIfAbsent: async (record) => {
      this.events.push(`record:${record.taskId}:${record.dueDate}:${record.daysLeft}`);
      const key = `${record.taskId}|${record.dueDate}|${record.daysLeft}`;
      if (this.reminders.has(key)) return false;
      this.reminders.set(key, record);
      return true;
    },
  };

  handler(batchSize?: number) {
    return new ScanDueSoonTasksHandler(
      this.reader,
      this.store,
      {
        publish: async (data) => {
          this.events.push(`publish:${data.taskId}:${data.dueDate}:${data.daysLeft}`);
          this.published.push(data);
        },
      },
      {
        run: async <T>(fn: () => Promise<T>) => {
          this.events.push('tx:begin');
          try {
            return await fn();
          } finally {
            this.events.push('tx:end');
          }
        },
      },
      { now: () => '2026-12-15T01:00:00.000Z' },
      { next: () => `rem-${++this.seq}` },
      batchSize,
    );
  }
}

describe('ScanDueSoonTasksHandler', () => {
  it('selects eligible tasks, emits exact payload inside transaction, and filters ineligible tasks/projects', async () => {
    const h = new InMemoryHarness();
    h.projects.set('p-active', {
      id: 'p-active',
      key: 'PRJ',
      name: 'Alpha',
      status: 'active',
      managerId: 'pm-1',
      deletedAt: null,
    });
    h.projects.set('p-submitted', {
      id: 'p-submitted',
      key: 'SUB',
      name: 'Submitted Project',
      status: 'submitted',
      managerId: 'pm-2',
      deletedAt: null,
    });
    h.projects.set('p-completed', {
      id: 'p-completed',
      key: 'CMP',
      name: 'Completed',
      status: 'completed',
      managerId: 'pm-1',
      deletedAt: null,
    });
    h.projects.set('p-archived', {
      id: 'p-archived',
      key: 'ARC',
      name: 'Archived',
      status: 'archived',
      managerId: 'pm-1',
      deletedAt: null,
    });
    h.projects.set('p-deleted', {
      id: 'p-deleted',
      key: 'DEL',
      name: 'Deleted',
      status: 'active',
      managerId: 'pm-1',
      deletedAt: '2026-12-10T00:00:00.000Z',
    });

    // scheduledAt 2026-12-14T17:30:00.000Z in Asia/Ho_Chi_Minh => today = 2026-12-15
    // targets: 2026-12-18 (3), 2026-12-17 (2), 2026-12-16 (1)
    h.tasks.push(
      {
        id: 't1',
        projectId: 'p-active',
        number: 12,
        title: 'Due in 3 days',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't2',
        projectId: 'p-submitted',
        number: 4,
        title: 'Submitted unassigned',
        status: 'in_review',
        dueDate: '2026-12-17',
        assigneeId: null,
        deletedAt: null,
      },
      {
        id: 't3',
        projectId: 'p-active',
        number: 15,
        title: 'Assignee is PM',
        status: 'in_progress',
        dueDate: '2026-12-16',
        assigneeId: 'pm-1',
        deletedAt: null,
      },
      // Excluded: done, deleted, wrong dates, completed/archived/deleted/missing project
      {
        id: 't-done',
        projectId: 'p-active',
        number: 2,
        title: 'Done task',
        status: 'done',
        dueDate: '2026-12-16',
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't-deleted',
        projectId: 'p-active',
        number: 3,
        title: 'Deleted task',
        status: 'todo',
        dueDate: '2026-12-16',
        assigneeId: 'user-1',
        deletedAt: '2026-12-14T00:00:00.000Z',
      },
      {
        id: 't-today',
        projectId: 'p-active',
        number: 5,
        title: 'Due today',
        status: 'todo',
        dueDate: '2026-12-15',
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't-past',
        projectId: 'p-active',
        number: 6,
        title: 'Overdue',
        status: 'todo',
        dueDate: '2026-12-14',
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't-four',
        projectId: 'p-active',
        number: 7,
        title: 'Due in 4 days',
        status: 'todo',
        dueDate: '2026-12-19',
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't-none',
        projectId: 'p-active',
        number: 8,
        title: 'No due date',
        status: 'todo',
        dueDate: null,
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't-completed-proj',
        projectId: 'p-completed',
        number: 9,
        title: 'Completed project',
        status: 'todo',
        dueDate: '2026-12-16',
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't-archived-proj',
        projectId: 'p-archived',
        number: 10,
        title: 'Archived project',
        status: 'todo',
        dueDate: '2026-12-16',
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't-deleted-proj',
        projectId: 'p-deleted',
        number: 11,
        title: 'Deleted project',
        status: 'todo',
        dueDate: '2026-12-16',
        assigneeId: 'user-1',
        deletedAt: null,
      },
      {
        id: 't-missing-proj',
        projectId: 'p-missing',
        number: 13,
        title: 'Missing project',
        status: 'todo',
        dueDate: '2026-12-16',
        assigneeId: 'user-1',
        deletedAt: null,
      },
    );

    const result = await h.handler().execute({
      runId: 'task-due-soon:2026-12-14T17:30:00.000Z',
      scheduledAt: '2026-12-14T17:30:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
    });

    expect(result).toEqual({
      scanned: 7,
      reminded: 3,
      skippedDuplicates: 0,
      batches: 3,
    });
    expect(h.published).toEqual([
      {
        taskId: 't1',
        taskKey: 'PRJ-12',
        title: 'Due in 3 days',
        projectId: 'p-active',
        projectName: 'Alpha',
        dueDate: '2026-12-18',
        daysLeft: 3,
        assigneeId: 'user-1',
        managerId: 'pm-1',
      },
      {
        taskId: 't2',
        taskKey: 'SUB-4',
        title: 'Submitted unassigned',
        projectId: 'p-submitted',
        projectName: 'Submitted Project',
        dueDate: '2026-12-17',
        daysLeft: 2,
        assigneeId: null,
        managerId: 'pm-2',
      },
      {
        taskId: 't3',
        taskKey: 'PRJ-15',
        title: 'Assignee is PM',
        projectId: 'p-active',
        projectName: 'Alpha',
        dueDate: '2026-12-16',
        daysLeft: 1,
        assigneeId: 'pm-1',
        managerId: 'pm-1',
      },
    ]);
    expect(h.events.slice(0, 4)).toEqual([
      'tx:begin',
      'record:t1:2026-12-18:3',
      'publish:t1:2026-12-18:3',
      'tx:end',
    ]);
  });

  it('deduplicates repeated runs, sends once per day for 3/2/1, and re-reminds after dueDate change', async () => {
    const h = new InMemoryHarness();
    h.projects.set('p1', {
      id: 'p1',
      key: 'PRJ',
      name: 'Alpha',
      status: 'active',
      managerId: 'pm-1',
      deletedAt: null,
    });
    h.tasks.push({
      id: 't1',
      projectId: 'p1',
      number: 1,
      title: 'Track deadline',
      status: 'in_progress',
      dueDate: '2026-12-18',
      assigneeId: 'u1',
      deletedAt: null,
    });

    const handler = h.handler();
    const first = await handler.execute({
      runId: 'job:1',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    expect(first).toEqual({ scanned: 1, reminded: 1, skippedDuplicates: 0, batches: 1 });

    // Re-run on same day (even with different runId) => skipped
    const duplicate = await handler.execute({
      runId: 'job:2',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    expect(duplicate).toEqual({
      scanned: 1,
      reminded: 0,
      skippedDuplicates: 1,
      batches: 1,
    });

    // Day +1 (2026-12-16 -> daysLeft 2) and Day +2 (2026-12-17 -> daysLeft 1)
    await handler.execute({
      runId: 'job:3',
      scheduledAt: '2026-12-16T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    await handler.execute({
      runId: 'job:4',
      scheduledAt: '2026-12-17T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    expect(h.published.map((p) => [p.dueDate, p.daysLeft])).toEqual([
      ['2026-12-18', 3],
      ['2026-12-18', 2],
      ['2026-12-18', 1],
    ]);

    // Move dueDate to 2026-12-20 on 2026-12-17 => daysLeft 3 for new dueDate reminds again
    h.tasks[0].dueDate = '2026-12-20';
    const moved = await handler.execute({
      runId: 'job:5',
      scheduledAt: '2026-12-17T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    expect(moved).toEqual({ scanned: 1, reminded: 1, skippedDuplicates: 0, batches: 1 });
    expect(h.published[3]).toMatchObject({
      taskId: 't1',
      dueDate: '2026-12-20',
      daysLeft: 3,
    });
  });

  it('continues scanning bounded batches even when an entire page is ineligible', async () => {
    const h = new InMemoryHarness();
    h.projects.set('p-active', {
      id: 'p-active',
      key: 'PRJ',
      name: 'Active',
      status: 'active',
      managerId: 'pm-1',
      deletedAt: null,
    });
    h.projects.set('p-completed', {
      id: 'p-completed',
      key: 'CMP',
      name: 'Completed',
      status: 'completed',
      managerId: 'pm-1',
      deletedAt: null,
    });
    h.tasks.push(
      {
        id: 't1',
        projectId: 'p-completed',
        number: 1,
        title: 'Ineligible 1',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: null,
        deletedAt: null,
      },
      {
        id: 't2',
        projectId: 'p-completed',
        number: 2,
        title: 'Ineligible 2',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: null,
        deletedAt: null,
      },
      {
        id: 't3',
        projectId: 'p-active',
        number: 3,
        title: 'Eligible 3',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: 'u1',
        deletedAt: null,
      },
      {
        id: 't4',
        projectId: 'p-active',
        number: 4,
        title: 'Eligible 4',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: 'u2',
        deletedAt: null,
      },
      {
        id: 't5',
        projectId: 'p-active',
        number: 5,
        title: 'Eligible 5',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: 'u3',
        deletedAt: null,
      },
    );

    const result = await h.handler(2).execute({
      runId: 'job:batch',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3],
    });

    expect(result).toEqual({
      scanned: 5,
      reminded: 3,
      skippedDuplicates: 0,
      batches: 3,
    });
    expect(h.published.map((item) => item.taskId)).toEqual(['t3', 't4', 't5']);
  });

  it('commits each batch independently and resumes after a later batch fails without duplicating reminders', async () => {
    const h = new InMemoryHarness();
    h.projects.set('p1', {
      id: 'p1',
      key: 'PRJ',
      name: 'Alpha',
      status: 'active',
      managerId: 'pm-1',
      deletedAt: null,
    });
    for (let i = 1; i <= 5; i += 1) {
      h.tasks.push({
        id: `t${i}`,
        projectId: 'p1',
        number: i,
        title: `Task ${i}`,
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: `u${i}`,
        deletedAt: null,
      });
    }

    let publishCalls = 0;
    const handler = new ScanDueSoonTasksHandler(
      h.reader,
      h.store,
      {
        publish: async (data) => {
          publishCalls += 1;
          if (publishCalls === 3) {
            throw new Error('batch-2-failed');
          }
          h.published.push(data);
        },
      },
      {
        // Mimics per-batch transaction commit/rollback in isolation
        run: async <T>(fn: () => Promise<T>) => {
          const snapshot = new Map(h.reminders);
          const publishedLen = h.published.length;
          h.events.push('tx:begin');
          try {
            const out = await fn();
            h.events.push('tx:commit');
            return out;
          } catch (error) {
            h.reminders.clear();
            for (const [k, v] of snapshot) h.reminders.set(k, v);
            h.published.length = publishedLen;
            h.events.push('tx:rollback');
            throw error;
          }
        },
      },
      { now: () => '2026-12-15T01:00:00.000Z' },
      { next: () => `rem-${Math.random()}` },
      2,
    );

    await expect(
      handler.execute({
        runId: 'job:partial',
        scheduledAt: '2026-12-15T01:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3],
      }),
    ).rejects.toThrow('batch-2-failed');

    // Batch 1 (t1, t2) committed in its own tx; batch 2 rolled back
    expect(h.published.map((p) => p.taskId)).toEqual(['t1', 't2']);
    expect(h.reminders.size).toBe(2);

    // Redelivery processes all batches, skips t1/t2 via reminders store, and finishes t3..t5
    const second = await handler.execute({
      runId: 'job:partial',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3],
    });
    expect(second).toEqual({
      scanned: 5,
      reminded: 3,
      skippedDuplicates: 2,
      batches: 3,
    });
    expect(h.published.map((p) => p.taskId)).toEqual([
      't1',
      't2',
      't3',
      't4',
      't5',
    ]);
    expect(h.reminders.size).toBe(5);
  });

  it('re-checks eligibility in-transaction, locks each project once per batch, and raises TransientTransactionError on lock conflict', async () => {
    const h = new InMemoryHarness();
    h.projects.set('p1', {
      id: 'p1',
      key: 'PRJ',
      name: 'Alpha',
      status: 'active',
      managerId: 'pm-old',
      deletedAt: null,
    });
    h.tasks.push(
      {
        id: 't1',
        projectId: 'p1',
        number: 1,
        title: 'Task 1',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: 'u1',
        deletedAt: null,
      },
      {
        id: 't2',
        projectId: 'p1',
        number: 2,
        title: 'Task 2',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: 'u2',
        deletedAt: null,
      },
      {
        id: 't3',
        projectId: 'p1',
        number: 3,
        title: 'Task 3 completed before tx',
        status: 'todo',
        dueDate: '2026-12-18',
        assigneeId: 'u3',
        deletedAt: null,
      },
    );

    const baseReader = h.reader;
    let firstTxRead = true;
    const reader: DueSoonTaskReader = {
      ...baseReader,
      findTasksByIds: async (taskIds) => {
        if (firstTxRead) {
          firstTxRead = false;
          // Mutate live state before the transaction re-reads
          h.tasks[1].assigneeId = 'u2-new';
          h.tasks[2].status = 'done';
          h.projects.set('p1', {
            id: 'p1',
            key: 'PRJ',
            name: 'Alpha',
            status: 'active',
            managerId: 'pm-new',
            deletedAt: null,
          });
        }
        return baseReader.findTasksByIds(taskIds);
      },
    };

    const handler = new ScanDueSoonTasksHandler(
      reader,
      h.store,
      { publish: async (data) => void h.published.push(data) },
      { run: async <T>(fn: () => Promise<T>) => fn() },
      { now: () => '2026-12-15T01:00:00.000Z' },
      { next: () => 'rem-1' },
    );

    const result = await handler.execute({
      runId: 'job:reread',
      scheduledAt: '2026-12-15T01:00:00.000Z',
      timezone: 'Asia/Ho_Chi_Minh',
      daysBefore: [3],
    });
    expect(result).toEqual({
      scanned: 3,
      reminded: 2,
      skippedDuplicates: 0,
      batches: 1,
    });
    expect(h.published.map((p) => [p.taskId, p.assigneeId, p.managerId])).toEqual([
      ['t1', 'u1', 'pm-new'],
      ['t2', 'u2-new', 'pm-new'],
    ]);
    // Both tasks locked, but project p1 locked only once in the batch transaction
    expect(h.taskLocks).toEqual(['t1', 't2']);
    expect(h.projectLocks).toEqual(['p1']);

    // Returning false from lockTaskForReminder or lockProjectForReminder throws TransientTransactionError
    const conflictTaskHandler = new ScanDueSoonTasksHandler(
      {
        ...baseReader,
        lockTaskForReminder: async () => false,
      },
      { recordIfAbsent: async () => true },
      { publish: jest.fn() },
      { run: async <T>(fn: () => Promise<T>) => fn() },
      { now: () => '2026-12-15T01:00:00.000Z' },
      { next: () => 'rem-x' },
    );
    await expect(
      conflictTaskHandler.execute({
        runId: 'job:conflict-task',
        scheduledAt: '2026-12-15T01:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3],
      }),
    ).rejects.toMatchObject({
      errorLabels: ['TransientTransactionError'],
    });

    const conflictProjectHandler = new ScanDueSoonTasksHandler(
      {
        ...baseReader,
        lockProjectForReminder: async () => false,
      },
      { recordIfAbsent: async () => true },
      { publish: jest.fn() },
      { run: async <T>(fn: () => Promise<T>) => fn() },
      { now: () => '2026-12-15T01:00:00.000Z' },
      { next: () => 'rem-y' },
    );
    await expect(
      conflictProjectHandler.execute({
        runId: 'job:conflict-proj',
        scheduledAt: '2026-12-15T01:00:00.000Z',
        timezone: 'Asia/Ho_Chi_Minh',
        daysBefore: [3],
      }),
    ).rejects.toMatchObject({
      errorLabels: ['TransientTransactionError'],
    });
  });
});
