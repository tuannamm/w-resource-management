import { ProjectSettlementHandler } from '../project-review/project-settlement.handler';
import { BudgetReservation } from '../../domain/time-tracking/time-tracking';
import { TimeEntry } from '../../domain/time-tracking/time-tracking';
import { Timesheet } from '../../domain/time-tracking/time-tracking';
import { Task } from '../../domain/task/task';
import { Project } from '../../domain/project/project';
import { noopListViewProjector } from '../ports/list-views.ports';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { TaskCompletedData } from '../ports/task-completion.ports';
import type { TaskListViewRecord } from '../read-models/list-views.types';
import {
  FakeBudget,
  FakeClock,
  FakeRepository,
} from '../time-tracking/fakes.spec';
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
      return p && !p.deletedAt
        ? Project.reconstitute(structuredClone(p))
        : null;
    },
    findMany: async (ids) =>
      ids
        .map((id) => projects.get(id))
        .filter((p): p is Project => Boolean(p && !p.deletedAt))
        .map((p) => Project.reconstitute(structuredClone(p))),
    findByIdempotency: async () => null,
    create: async () => undefined,
    save: async () => true,
    nextApprovalRevision: async () => 1,
    lockManager: async () => true,
    lockActiveForTask: async () => true,
  };
  const taskRepo: TaskRepository = {
    find: async (id) => {
      const t = tasks.get(id);
      return t && !t.deletedAt ? Task.reconstitute(structuredClone(t)) : null;
    },
    findMany: async (ids) =>
      ids
        .map((id) => tasks.get(id))
        .filter((t): t is Task => Boolean(t && !t.deletedAt))
        .map((t) => Task.reconstitute(structuredClone(t))),
    findByIdempotency: async () => null,
    nextNumber: async () => 1,
    create: async () => undefined,
    save: async (task, expectedVersion) => {
      if (tasks.get(task.id)?.version !== expectedVersion) return false;
      tasks.set(task.id, Task.reconstitute(structuredClone(task)));
      return true;
    },
    countOpen: async () => 0,
    reassignOpen: async () => 0,
  };

  projects.set(
    'proj-1',
    Project.reconstitute({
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
    }),
  );

  tasks.set(
    'task-1',
    Task.reconstitute({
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
    }),
  );

  timeTracking.sheetRows.set(
    'ts-1',
    Timesheet.reconstitute({
      id: 'ts-1',
      projectId: 'proj-1',
      weekStart: '2026-11-30',
      status: 'submitted',
      submittedAt: new Date('2026-12-07T09:00:00.000Z'),
      createdAt: new Date('2026-12-07T09:00:00.000Z'),
      updatedAt: new Date('2026-12-07T09:00:00.000Z'),
      version: 1,
    }),
  );

  const warnings: string[] = [];
  const budget = new FakeBudget();
  budget.setProject('proj-1', 120);
  const taskViews = new Map<string, TaskListViewRecord>();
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
    noopListViewProjector,
    { findById: async (id) => taskViews.get(id) ?? null },
    budget,
    { warn: (msg) => warnings.push(msg) },
  );

  return {
    handler,
    projects,
    tasks,
    timeTracking,
    completedEvents,
    taskViews,
    budget,
    warnings,
  };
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
        typeId: null,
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
      timeTracking.sheetRows.set(
        'ts-1',
        Timesheet.reconstitute({
          ...timeTracking.sheetRows.get('ts-1')!.toSnapshot(),
          status,
        }),
      );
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

  it.each(['approved', 'rejected'] as const)(
    'ignores %s task decision when project is archived or deleted',
    async (decision) => {
      const archivedSetup = setup();
      archivedSetup.projects.get('proj-1')!.status = 'archived';
      expect(
        await archivedSetup.handler.execute({
          decision,
          requestId: 'req-archived',
          subject: { type: 'task', id: 'task-1' },
          decidedBy: 'pm-1',
          occurredAt: decidedAtIso,
        }),
      ).toBe('ignored');
      expect(archivedSetup.tasks.get('task-1')?.status).toBe('in_review');
      expect(archivedSetup.completedEvents).toHaveLength(0);

      const deletedSetup = setup();
      deletedSetup.projects.get('proj-1')!.deletedAt = nowIso;
      expect(
        await deletedSetup.handler.execute({
          decision,
          requestId: 'req-deleted',
          subject: { type: 'task', id: 'task-1' },
          decidedBy: 'pm-1',
          occurredAt: decidedAtIso,
        }),
      ).toBe('ignored');
      expect(deletedSetup.tasks.get('task-1')?.status).toBe('in_review');
      expect(deletedSetup.completedEvents).toHaveLength(0);
    },
  );

  it('ignores stale approval decision when task view tracks a newer pending requestId', async () => {
    const { handler, tasks, taskViews, completedEvents } = setup();
    taskViews.set(
      'task-1',
      Task.reconstitute({
        id: 'task-1',
        projectId: 'proj-1',
        projectKey: 'PRJ',
        projectName: 'Platform',
        key: 'PRJ-1',
        number: 1,
        title: 'Ship RM1',
        status: 'in_review',
        priority: 'medium',
        dueDate: null,
        assigneeId: 'mem-1',
        assigneeName: null,
        participantIds: ['pm-1', 'mem-1'],
        approval: {
          pending: true,
          requestId: 'req-round-2',
          approverIds: ['pm-1'],
        },
        updatedAt: nowIso,
        createdAt: nowIso,
        sourceVersion: 2,
      }),
    );
    const outcome = await handler.execute({
      decision: 'approved',
      requestId: 'req-round-1',
      subject: { type: 'task', id: 'task-1' },
      decidedBy: 'pm-1',
      occurredAt: decidedAtIso,
    });
    expect(outcome).toBe('ignored');
    expect(tasks.get('task-1')?.status).toBe('in_review');
    expect(completedEvents).toHaveLength(0);
  });

  it.each(['approved', 'rejected'] as const)(
    'R2: ignores %s decision for already-decided requestId even when view.approval is null',
    async (decision) => {
      const { handler, tasks, taskViews, completedEvents } = setup();
      taskViews.set(
        'task-1',
        Task.reconstitute({
          id: 'task-1',
          projectId: 'proj-1',
          projectKey: 'PRJ',
          projectName: 'Platform',
          key: 'PRJ-1',
          number: 1,
          title: 'Ship RM1',
          status: 'in_review',
          priority: 'medium',
          dueDate: null,
          assigneeId: 'mem-1',
          assigneeName: null,
          participantIds: ['pm-1', 'mem-1'],
          approval: null,
          decidedRequestIds: ['req-round-1'],
          updatedAt: nowIso,
          createdAt: nowIso,
          sourceVersion: 3,
        }),
      );

      const ignoredOutcome = await handler.execute({
        decision,
        requestId: 'req-round-1',
        subject: { type: 'task', id: 'task-1' },
        decidedBy: 'pm-1',
        occurredAt: decidedAtIso,
      });
      expect(ignoredOutcome).toBe('ignored');
      expect(tasks.get('task-1')?.status).toBe('in_review');
      expect(completedEvents).toHaveLength(0);

      const round2Outcome = await handler.execute({
        decision,
        requestId: 'req-round-2',
        subject: { type: 'task', id: 'task-1' },
        decidedBy: 'pm-1',
        occurredAt: decidedAtIso,
      });
      expect(round2Outcome).toBe('applied');
      expect(tasks.get('task-1')?.status).toBe(
        decision === 'approved' ? 'done' : 'in_progress',
      );
    },
  );

  it('B3: ignores stale or mismatched timesheet requestIds while applying matching currentApprovalRequestId', async () => {
    const { handler, timeTracking } = setup();
    timeTracking.sheetRows.set(
      'ts-1',
      Timesheet.reconstitute({
        ...timeTracking.sheetRows.get('ts-1')!.toSnapshot(),
        currentApprovalRequestId: 'req-round-2',
        decidedRequestIds: ['req-round-1'],
      }),
    );
    await expect(
      handler.execute({
        decision: 'rejected',
        requestId: 'req-round-1',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'senior-1',
        occurredAt: decidedAtIso,
        note: 'stale replay',
      }),
    ).resolves.toBe('ignored');
    await expect(
      handler.execute({
        decision: 'approved',
        requestId: 'req-other',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'senior-1',
        occurredAt: decidedAtIso,
      }),
    ).resolves.toBe('ignored');
    expect(timeTracking.sheetRows.get('ts-1')?.status).toBe('submitted');

    await expect(
      handler.execute({
        decision: 'approved',
        requestId: 'req-round-2',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'senior-1',
        occurredAt: decidedAtIso,
      }),
    ).resolves.toBe('applied');
    expect(timeTracking.sheetRows.get('ts-1')?.decidedRequestIds).toEqual([
      'req-round-1',
      'req-round-2',
    ]);
  });

  it('B1: refuses unchecked consume when a released hold exceeds remaining budget, and logs safe warning when no hold ever existed', async () => {
    const { handler, timeTracking, budget, warnings } = setup();
    timeTracking.entryRows.set(
      'e-1',
      TimeEntry.reconstitute({
        id: 'e-1',
        userId: 'mem-1',
        createdBy: 'mem-1',
        projectId: 'proj-1',
        taskId: 'task-1',
        workDate: '2026-11-30',
        weekStart: '2026-11-30',
        durationMinutes: 120,
        billable: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    );
    budget.snapshots.get('proj-1')!.reservedMinutes = 60;
    budget.rows.set(
      'req-released',
      BudgetReservation.reconstitute({
        requestId: 'req-released',
        projectId: 'proj-1',
        timesheetId: 'ts-1',
        minutes: 120,
        status: 'released',
        createdAt: new Date(),
        expiresAt: new Date(),
      }),
    );
    await expect(
      handler.execute({
        decision: 'approved',
        requestId: 'req-released',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'senior-1',
        occurredAt: decidedAtIso,
        note: 'secret user note',
      }),
    ).resolves.toBe('ignored');
    expect(timeTracking.sheetRows.get('ts-1')?.status).toBe('submitted');
    expect(budget.snapshots.get('proj-1')?.consumedMinutes).toBe(0);
    expect(warnings[0]).not.toContain('secret user note');

    // No-hold fallback (precheck not configured) still approves and warns safely.
    await expect(
      handler.execute({
        decision: 'approved',
        requestId: 'req-nohold',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'senior-1',
        occurredAt: decidedAtIso,
        note: 'another secret note',
      }),
    ).resolves.toBe('applied');
    expect(budget.snapshots.get('proj-1')?.consumedMinutes).toBe(120);
    expect(warnings[1]).toContain('pre-check not configured');
    expect(warnings[1]).not.toContain('another secret note');
  });
});

describe.each(['changes_requested', 'withdrawn'] as const)(
  '%s approval return',
  (decision) => {
    it('returns a task to in_progress without publishing completion', async () => {
      const { handler, tasks, completedEvents } = setup();
      const input = {
        decision,
        requestId: 'return-1',
        subject: { type: 'task', id: 'task-1' },
        decidedBy: 'reviewer',
        occurredAt: decidedAtIso,
        note: 'Please edit',
      };
      expect(await handler.execute(input)).toBe('applied');
      expect(tasks.get('task-1')).toMatchObject({
        status: 'in_progress',
        version: 3,
      });
      expect(completedEvents).toHaveLength(0);
      expect(await handler.execute(input)).toBe('ignored');
    });

    it('returns a timesheet to draft, releases its hold and ignores an old request after resubmission', async () => {
      const { handler, timeTracking, budget } = setup();
      await budget.reserve(
        BudgetReservation.create({
          requestId: 'return-1',
          projectId: 'proj-1',
          timesheetId: 'ts-1',
          minutes: 30,
          status: 'held',
          createdAt: new Date(nowIso),
          expiresAt: new Date(nowIso),
        }),
      );
      const input = {
        decision,
        requestId: 'return-1',
        subject: { type: 'timesheet', id: 'ts-1' },
        decidedBy: 'reviewer',
        occurredAt: decidedAtIso,
        note: 'Please edit',
      };
      expect(await handler.execute(input)).toBe('applied');
      const sheet = timeTracking.sheetRows.get('ts-1')!;
      expect(sheet).toMatchObject({
        status: 'draft',
        version: 2,
        decidedRequestIds: ['return-1'],
      });
      expect((await budget.reservation('return-1'))?.status).toBe('released');
      expect(await handler.execute(input)).toBe('ignored');
      timeTracking.sheetRows.set(
        'ts-1',
        Timesheet.reconstitute({
          ...sheet.toSnapshot(),
          status: 'submitted',
          version: 3,
        }),
      );
      expect(await handler.execute(input)).toBe('ignored');
      expect(timeTracking.sheetRows.get('ts-1')?.status).toBe('submitted');
    });
  },
);

it.each(['changes_requested', 'withdrawn'] as const)(
  'reconciles a final project %s status without marking it rejected',
  async (status) => {
    const project = Project.reconstitute({
      id: 'project',
      name: 'Project',
      managerId: 'pm',
      status: 'submitted',
      reviewRound: 1,
      version: 1,
      deletedAt: null,
    });
    const reservation = BudgetReservation.create({
      requestId: 'request',
      projectId: 'project',
      timesheetId: 'project',
      subjectType: 'project',
      reviewRound: 1,
      minutes: 30,
      status: 'held',
      createdAt: new Date(nowIso),
      expiresAt: new Date(nowIso),
    });
    const handler = new ProjectSettlementHandler(
      { find: async () => project } as unknown as ProjectRepository,
      {} as never,
      {} as never,
      { reservation: async () => reservation } as never,
      { now: () => new Date(nowIso) },
      {} as never,
      {} as never,
      noopListViewProjector,
    );
    const decide = jest.spyOn(handler, 'decide').mockResolvedValue('applied');
    expect(await handler.reconcile('request', status)).toBe(true);
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'request', decision: status }),
    );
  },
);
