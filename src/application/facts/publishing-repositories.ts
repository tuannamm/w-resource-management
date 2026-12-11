/**
 * Every state change goes through these repository ports, so publishing here
 * covers all command, approval, settlement and cleanup paths. Each write is
 * already version-guarded, so the "before" read in the same transaction is the
 * state it replaces.
 */
import type { Task } from '../../domain/task/task';
import type { TimeEntry } from '../../domain/time-tracking/time-tracking';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { TypeRepository } from '../ports/type.ports';
import type { TypeKind } from '../../domain/type/type';
import type {
  BudgetRepository,
  TimeTrackingRepository,
} from '../time-tracking/ports';
import {
  projectRow,
  taskCreatedRow,
  taskRow,
  timeEntryFact,
  typeFact,
  type BudgetFact,
  type ResourceFacts,
} from './resource-facts';

/** Same instance behaviour, with the listed methods replaced. */
function override<T extends object>(inner: T, methods: Partial<T>): T {
  return Object.assign(Object.create(inner) as T, methods);
}

/** Keys whose value was set, changed or cleared, in key order. */
function changedCustomFields(before: Task, after: Task): string[] {
  const [old, now] = [before.customFields ?? {}, after.customFields ?? {}];
  return [...new Set([...Object.keys(old), ...Object.keys(now)])]
    .filter((key) => JSON.stringify(old[key]) !== JSON.stringify(now[key]))
    .sort();
}

export function publishingProjects<T extends ProjectRepository>(
  inner: T,
  facts: ResourceFacts,
): T {
  return override<T>(inner, {
    create: async (project) => {
      await inner.create(project);
      await facts.publish('project.created', projectRow(project));
    },
    save: async (project, expectedVersion) => {
      const before = await inner.find(project.id);
      const saved = await inner.save(project, expectedVersion);
      if (!saved || !before) return saved;
      const row = projectRow(project);
      if (project.deletedAt) await facts.publish('project.deleted', row);
      else if (before.status !== project.status) {
        // Review transitions are announced by their own project.* events.
        if (project.status === 'archived')
          await facts.publish('project.archived', row);
        else if (before.status === 'archived')
          await facts.publish('project.restored', row);
      } else if (before.managerId === project.managerId) {
        const removed = before.members.filter(
          (member) => !row.memberIds.includes(member.userId),
        );
        for (const { userId } of removed)
          await facts.publish('project.member_removed', { ...row, userId });
        // Additions and manager changes are announced by their handlers.
        if (!removed.length && project.members.length === before.members.length)
          await facts.publish('project.updated', row);
      }
      return saved;
    },
  } as Partial<T>);
}

export function publishingTasks<
  T extends TaskRepository & {
    findOpen(projectId: string, assigneeId: string): Promise<Task[]>;
  },
>(inner: T, facts: ResourceFacts): T {
  return override<T>(inner, {
    create: async (task) => {
      await inner.create(task);
      await facts.publish('task.created', taskCreatedRow(task));
    },
    save: async (task, expectedVersion) => {
      const before = await inner.find(task.id);
      const saved = await inner.save(task, expectedVersion);
      if (!saved || !before) return saved;
      const row = taskRow(task);
      const changedKeys = changedCustomFields(before, task);
      if (!task.deletedAt && changedKeys.length && task.schemaVersion)
        await facts.publish('task.custom_fields_changed', {
          taskId: task.id,
          projectId: task.projectId,
          schemaVersion: task.schemaVersion,
          changedKeys,
          entityVersion: task.version,
        });
      if (task.deletedAt) await facts.publish('task.deleted', row);
      else if (before.status !== task.status)
        await facts.publish('task.status_changed', {
          ...row,
          from: before.status,
          to: task.status,
        });
      // Assigning to a user is announced as task.assigned by the handler.
      else if (before.assigneeId !== null && task.assigneeId === null)
        await facts.publish('task.assignee_changed', {
          ...row,
          previousAssigneeId: before.assigneeId,
        });
      return saved;
    },
    reassignOpen: async (projectId, assigneeId, newAssigneeId, now) => {
      const open = await inner.findOpen(projectId, assigneeId);
      const count = await inner.reassignOpen(
        projectId,
        assigneeId,
        newAssigneeId,
        now,
      );
      for (const task of open)
        await facts.publish('task.assignee_changed', {
          ...taskRow(task),
          assigneeId: newAssigneeId,
          previousAssigneeId: assigneeId,
          entityVersion: task.version + 1,
        });
      return count;
    },
  } as Partial<T>);
}

export function publishingTypes<T extends TypeRepository>(
  inner: T,
  kind: TypeKind,
  facts: ResourceFacts,
): T {
  return override<T>(inner, {
    create: async (type) => {
      await inner.create(type);
      await facts.publish(`${kind}_type.created`, typeFact(type));
    },
    save: async (type, expectedVersion) => {
      const before = await inner.find(type.id);
      const saved = await inner.save(type, expectedVersion);
      if (!saved || !before) return saved;
      const action =
        before.active === type.active
          ? 'updated'
          : type.active
            ? 'activated'
            : 'deactivated';
      await facts.publish(`${kind}_type.${action}`, typeFact(type));
      return saved;
    },
  } as Partial<T>);
}

export function publishingTimeTracking<
  T extends TimeTrackingRepository & {
    /** Includes soft-deleted entries. */
    anyEntry(id: string): Promise<TimeEntry | null>;
    anyEntries(ids: readonly string[]): Promise<TimeEntry[]>;
  },
>(inner: T, facts: ResourceFacts): T {
  // A removed entry stays a tombstone, also when approval re-stamps it.
  const changed = (entry: TimeEntry, before: TimeEntry | null) => ({
    key: entry.deletedAt
      ? ('time_entry.deleted' as const)
      : ('time_entry.updated' as const),
    data: timeEntryFact(entry, before),
  });
  return override<T>(inner, {
    createEntry: async (entry) => {
      const created = await inner.createEntry(entry);
      if (created === entry)
        await facts.publish('time_entry.created', timeEntryFact(entry, null));
      return created;
    },
    updateEntry: async (entry, expectedVersion) => {
      const before = await inner.anyEntry(entry.id);
      await inner.updateEntry(entry, expectedVersion);
      const { key, data } = changed(entry, before);
      await facts.publish(key, data);
    },
    updateEntries: async (updates) => {
      const before = new Map(
        (await inner.anyEntries(updates.map(({ entry }) => entry.id))).map(
          (entry) => [entry.id, entry],
        ),
      );
      await inner.updateEntries(updates);
      await facts.publishAll(
        updates.map(({ entry }) =>
          changed(entry, before.get(entry.id) ?? null),
        ),
      );
    },
    deleteEntry: async (id, userId, expectedVersion) => {
      const before = await inner.entry(id);
      await inner.deleteEntry(id, userId, expectedVersion);
      if (!before) return;
      const fact = timeEntryFact(before, before);
      await facts.publish('time_entry.deleted', {
        ...fact,
        minutes: 0,
        entityVersion: fact.entityVersion + 1,
      });
    },
    saveDecidedSheet: async (sheet, expectedVersion) => {
      await inner.saveDecidedSheet.call(inner, sheet, expectedVersion);
      if (sheet.status !== 'approved' && sheet.status !== 'rejected') return;
      await facts.publish(`timesheet.${sheet.status}`, {
        timesheetId: sheet.id,
        projectId: sheet.projectId,
        weekStart: sheet.weekStart,
        status: sheet.status,
        entityVersion: sheet.version,
      });
    },
  } as Partial<T>);
}

export function publishingBudget<
  T extends BudgetRepository & {
    budgetFact(projectId: string): Promise<BudgetFact | null>;
  },
>(inner: T, facts: ResourceFacts): T {
  const changed = async (projectId: string) => {
    const fact = await inner.budgetFact(projectId);
    if (fact) await facts.publish('project.budget_changed', fact);
  };
  const settle = async (requestId: string, to: 'commit' | 'release') => {
    const before = await inner.reservation(requestId);
    const result = await inner[to](requestId);
    // Releasing a zero-minute guard moves no counter.
    if (result && before?.status === 'held' && result.minutes !== 0)
      await changed(result.projectId);
    return result;
  };
  return override<T>(inner, {
    reserve: async (reservation) => {
      const before = await inner.reservation(reservation.requestId);
      const outcome = await inner.reserve(reservation);
      if (outcome.ok && (!before || before.status === 'released'))
        await changed(reservation.projectId);
      return outcome;
    },
    commit: (requestId) => settle(requestId, 'commit'),
    release: (requestId) => settle(requestId, 'release'),
    commitWithoutHold: async (reservation) => {
      await inner.commitWithoutHold(reservation);
      if (reservation.minutes !== 0) await changed(reservation.projectId);
    },
  } as Partial<T>);
}
