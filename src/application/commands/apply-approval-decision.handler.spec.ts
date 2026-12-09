import type { Project } from '../../domain/project/project';
import type { Task } from '../../domain/task/task';
import type { Timesheet } from '../../domain/time-tracking/time-tracking';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { TaskCompletedData } from '../ports/task-completion.ports';
import { FakeClock, FakeRepository } from '../time-tracking/fakes.spec';
import { ApplyApprovalDecisionHandler } from './apply-approval-decision.handler';

const nowIso = '2026-12-08T10:00:00.000Z';
const decidedAtIso = '2026-12-08T09:55:00.000Z';

function setup() {
  const projects = new Map<string, Project>();
  const tasks = new Map<string, Task>();
  const timeTracking = new FakeRepository();
  const completedEvents: TaskCompletedData[] = [];

  const projectRepo: ProjectRepository = {
    find: async (id) => {
      const p = projects.get(id);
      return p && !p.deletedAt ? structuredClone(p) : null;
    },
    findByIdempotency: async () => null,
    list: async () => {
      throw new Error('unused');
    },
    create: async () => undefined,
    save: async () => true,
    nextApprovalRevision: async () => 1,
    lockManager: async () => true,
    lockActiveForTask: async () => true,
  };
  const taskRepo: TaskRepository = {
    find: async (id) => {
      const t = tasks.get(id);
      return t && !t.deletedAt ? structuredClone(t) : null;
    },
    findByIdempotency: async () => null,
    list: async () => {
      throw new Error('unused');
    },
    nextNumber: async () => 1,
    create: async () => undefined,
    save: async (task, expectedVersion) => {
      if (tasks.get(task.id)?.version !== expectedVersion) return false;
      tasks.set(task.id, structuredClone(task));
      return true;
    },
    countOpen: async () => 0,
    reassignOpen: async () => 0,
  };

  projects.set('proj-1', {
    id: 'proj-1',
    key: 'PRJ',
    name: 'Platform',
    status: 'active',
    managerId: 'pm-1',
    managerAssignedBy: 'admin',
    managerAssignedAt: nowIso,
    members: [{ userId: 'mem-1', addedBy: 'pm-1', addedAt: nowIso }],
    createdBy: 'admin',
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
    deletedAt: null,
  });

  tasks.set('task-1', {
    id: 'task-1',
    projectId: 'proj-1',
    number: 1,
    title: 'Ship RM1',
    status: 'in_review',
    priority: 'medium',
    assigneeId: 'mem-1',
    reporterId: 'pm-1',
    labels: [],
    createdBy: 'pm-1',
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 2,
    deletedAt: null,
  });

  timeTracking.sheetRows.set('ts-1', {
    id: 'ts-1',
    userId: 'mem-1',
    weekStart: '2026-11-30',
    status: 'submitted',
    submittedAt: new Date('2026-12-07T09:00:00.000Z'),
    createdAt: new Date('2026-12-07T09:00:00.000Z'),
    updatedAt: new Date('2026-12-07T09:00:00.000Z'),
    version: 1,
  } as Timesheet);

  const handler = new ApplyApprovalDecisionHandler(
    projectRepo,
    taskRepo,
    { now: () => nowIso },
    {
      publish: (data) => {
        completedEvents.push(data);
      },
    },
    timeTracking,
    new FakeClock(),
  );

  return { handler, projects, tasks, timeTracking, completedEvents };
}

describe('ApplyApprovalDecisionHandler', () => {
  it('approves a submitted timesheet and records review fields', async () => {
    const { handler, timeTracking, completedEvents } = setup();
    const outcome = await handler.execute({
      decision: 'approved',
      requestId: 'req-1',
      subject: { type: 'timesheet', id: 'ts-1' },
      decidedBy: 'senior-1',
      occurredAt: decidedAtIso,
      note: 'Looks good',
      auto: false,
    });
    expect(outcome).toBe('applied');
    expect(timeTracking.sheetRows.get('ts-1')).toMatchObject({
      status: 'approved',
      reviewedBy: 'senior-1',
      reviewedAt: new Date(decidedAtIso),
      reviewNote: 'Looks good',
      version: 2,
    });
    expect(completedEvents).toHaveLength(0);
  });

  it('rejects a submitted timesheet and records review fields', async () => {
    const { handler, timeTracking } = setup();
    const outcome = await handler.execute({
      decision: 'rejected',
      requestId: 'req-1',
      subject: { type: 'timesheet', id: 'ts-1' },
      decidedBy: 'senior-1',
      occurredAt: decidedAtIso,
      note: 'Missing Friday hours',
    });
    expect(outcome).toBe('applied');
    expect(timeTracking.sheetRows.get('ts-1')).toMatchObject({
      status: 'rejected',
      reviewedBy: 'senior-1',
      reviewedAt: new Date(decidedAtIso),
      reviewNote: 'Missing Friday hours',
      version: 2,
    });
  });

  it('approves an in_review task -> done, records review fields, and emits task.completed with completedBy = decidedBy', async () => {
    const { handler, tasks, completedEvents } = setup();
    const outcome = await handler.execute({
      decision: 'approved',
      requestId: 'req-2',
      subject: { type: 'task', id: 'task-1' },
      decidedBy: 'pm-1',
      occurredAt: decidedAtIso,
      note: 'LGTM',
      auto: true,
    });
    expect(outcome).toBe('applied');
    expect(tasks.get('task-1')).toMatchObject({
      status: 'done',
      reviewedBy: 'pm-1',
      reviewedAt: decidedAtIso,
      reviewNote: 'LGTM',
      updatedAt: nowIso,
      version: 3,
    });
    expect(completedEvents).toEqual([
      {
        taskId: 'task-1',
        projectId: 'proj-1',
        taskTitle: 'Ship RM1',
        projectName: 'Platform',
        completedBy: 'pm-1',
        completedAt: nowIso,
      },
    ]);
  });

  it('approves an in_review task without note and clears any stale reviewNote', async () => {
    const { handler, tasks } = setup();
    tasks.get('task-1')!.reviewNote = 'stale note';
    await handler.execute({
      decision: 'approved',
      requestId: 'req-2',
      subject: { type: 'task', id: 'task-1' },
      decidedBy: 'pm-1',
      occurredAt: decidedAtIso,
    });
    expect(tasks.get('task-1')).not.toHaveProperty('reviewNote');
    expect(tasks.get('task-1')).toMatchObject({
      status: 'done',
      reviewedBy: 'pm-1',
      reviewedAt: decidedAtIso,
    });
  });

  it('rejects an in_review task -> in_progress and saves reviewNote/reviewedBy/reviewedAt without emitting task.completed', async () => {
    const { handler, tasks, completedEvents } = setup();
    const outcome = await handler.execute({
      decision: 'rejected',
      requestId: 'req-3',
      subject: { type: 'task', id: 'task-1' },
      decidedBy: 'pm-1',
      occurredAt: decidedAtIso,
      note: 'Add integration tests',
    });
    expect(outcome).toBe('applied');
    expect(tasks.get('task-1')).toMatchObject({
      status: 'in_progress',
      reviewedBy: 'pm-1',
      reviewedAt: decidedAtIso,
      reviewNote: 'Add integration tests',
      updatedAt: nowIso,
      version: 3,
    });
    expect(completedEvents).toHaveLength(0);
  });

  it('ignores unknown subject types', async () => {
    const { handler, tasks, timeTracking, completedEvents } = setup();
    const outcome = await handler.execute({
      decision: 'approved',
      requestId: 'req-4',
      subject: { type: 'expense', id: 'exp-1' },
      decidedBy: 'senior-1',
      occurredAt: decidedAtIso,
    });
    expect(outcome).toBe('ignored');
    expect(tasks.get('task-1')?.status).toBe('in_review');
    expect(timeTracking.sheetRows.get('ts-1')?.status).toBe('submitted');
    expect(completedEvents).toHaveLength(0);
  });

  it('ignores missing timesheet or task records', async () => {
    const { handler, completedEvents } = setup();
    await expect(
      handler.execute({
        decision: 'approved',
        requestId: 'req-5',
        subject: { type: 'timesheet', id: 'missing-ts' },
        decidedBy: 'senior-1',
        occurredAt: decidedAtIso,
      }),
    ).resolves.toBe('ignored');
    await expect(
      handler.execute({
        decision: 'rejected',
        requestId: 'req-6',
        subject: { type: 'task', id: 'missing-task' },
        decidedBy: 'pm-1',
        occurredAt: decidedAtIso,
        note: 'nope',
      }),
    ).resolves.toBe('ignored');
    expect(completedEvents).toHaveLength(0);
  });

  it.each(['draft', 'approved', 'rejected'] as const)(
    'ignores timesheet decision when status is %s (not submitted)',
    async (status) => {
      const { handler, timeTracking } = setup();
      timeTracking.sheetRows.get('ts-1')!.status = status;
      const outcome = await handler.execute({
        decision: 'approved',
        requestId: 'req-7',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'senior-1',
        occurredAt: decidedAtIso,
      });
      expect(outcome).toBe('ignored');
      expect(timeTracking.sheetRows.get('ts-1')?.status).toBe(status);
      expect(timeTracking.sheetRows.get('ts-1')?.version).toBe(1);
    },
  );

  it.each(['todo', 'in_progress', 'done'] as const)(
    'ignores task decision when status is %s (not in_review)',
    async (status) => {
      const { handler, tasks, completedEvents } = setup();
      tasks.get('task-1')!.status = status;
      const outcome = await handler.execute({
        decision: 'approved',
        requestId: 'req-8',
        subject: { type: 'task', id: 'task-1' },
        decidedBy: 'pm-1',
        occurredAt: decidedAtIso,
      });
      expect(outcome).toBe('ignored');
      expect(tasks.get('task-1')?.status).toBe(status);
      expect(tasks.get('task-1')?.version).toBe(2);
      expect(completedEvents).toHaveLength(0);
    },
  );
});
