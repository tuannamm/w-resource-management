import { requireActive, type Project } from '../../domain/project/project';
import {
  canAssignTask,
  canManageProject,
  isParticipant,
} from '../../domain/project/project-access';
import { Task } from '../../domain/task/task';
import {
  applyValuePatch,
  validateNewValues,
  type FieldDefinition,
  type ValueContext,
} from '../../domain/type/custom-fields';
import { changeTaskStatus } from '../../domain/task/task-status';
import {
  noopListViewProjector,
  type ListViewProjector,
} from '../ports/list-views.ports';
import type {
  Clock,
  IdGenerator,
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import { anyTypeUsable, type TypeUsage } from '../ports/type.ports';
import {
  checkVersion,
  fail,
  isDuplicate,
  loadProject,
  loadTask,
  requireManager,
  requireTaskEditor,
  requireUnusedOrLive,
  saveTask,
  useType,
} from '../resource-support';
import { taskView } from '../resource-view';
import type {
  TaskAssignedPublisher,
  TaskReviewRequestedPublisher,
  TransactionRunner,
} from '../ports/task-completion.ports';

import {
  AssignTaskCommand,
  ChangeTaskStatusCommand,
  CreateTaskCommand,
  DeleteTaskCommand,
  UpdateTaskCommand,
} from './task.commands';

/** User fields accept the project manager and the members. */
const participantsOf = (project: Project): ValueContext => ({
  isParticipant: (userId) =>
    isParticipant({ userId, permissions: new Set() }, project),
});

function createProjectManagerLockConflictError(): Error {
  const error = new Error(
    'Project manager changed concurrently while requesting task review',
  ) as Error & { errorLabels: string[] };
  error.name = 'ProjectManagerLockConflictError';
  error.errorLabels = ['TransientTransactionError'];
  return error;
}
function createProjectTaskLockConflictError(): Error {
  const error = new Error(
    'Project changed concurrently during task mutation',
  ) as Error & { errorLabels: string[] };
  error.name = 'ProjectTaskLockConflictError';
  error.errorLabels = ['TransientTransactionError'];
  return error;
}
export class CreateTaskHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
    private readonly events: TaskAssignedPublisher,
    private readonly listViews: ListViewProjector = noopListViewProjector,
    private readonly types: TypeUsage = anyTypeUsable,
  ) {}
  async execute({ actor, projectId, input, key }: CreateTaskCommand) {
    if (key) {
      const existing = await this.tasks.findByIdempotency(actor.userId, key);
      if (existing) {
        requireUnusedOrLive(existing);
        const owner = await loadProject(
          this.projects,
          existing.projectId,
          actor,
        );
        return taskView(existing, owner);
      }
    }
    try {
      return await this.uow.run(async () => {
        const project = await loadProject(this.projects, projectId, actor);
        requireActive(project);
        if (!canManageProject(actor, project) && !isParticipant(actor, project))
          return fail('FORBIDDEN', 'Project participation required');
        if (
          input.assigneeId &&
          !isParticipant(
            { userId: input.assigneeId, permissions: new Set() },
            project,
          )
        )
          fail('INVALID_ASSIGNEE', 'Assignee must be a participant');
        if (
          !canManageProject(actor, project) &&
          input.assigneeId &&
          input.assigneeId !== actor.userId
        )
          fail('FORBIDDEN', 'Cannot assign another user');
        const locked = await this.projects.lockActiveForTask(project.id, {
          expectedVersion: project.version,
          assigneeId: input.assigneeId ?? null,
        });
        if (!locked) {
          throw createProjectTaskLockConflictError();
        }
        await useType(this.types, input.typeId);
        // Read after the lock above, so the schema cannot move before this commits.
        const schema =
          (await this.types.find(input.typeId))?.currentSchema() ?? null;
        const { schemaVersion, customFields, ...fields } = input;
        if (schema && schemaVersion !== undefined && schemaVersion !== schema.version)
          fail('SCHEMA_VERSION_CONFLICT', 'Task type fields changed', {
            currentSchemaVersion: schema.version,
          });
        const values = validateNewValues(
          schema?.fields ?? [],
          customFields,
          participantsOf(project),
        );
        const now = this.clock.now();
        const task = Task.create({
          ...fields,
          ...(schema
            ? { schemaVersion: schema.version, customFields: values }
            : {}),
          id: this.ids.next(),
          projectId,
          number: await this.tasks.nextNumber(projectId),
          status: 'todo',
          priority: input.priority ?? 'medium',
          assigneeId: input.assigneeId ?? null,
          reporterId: actor.userId,
          labels: input.labels ?? [],
          createdBy: actor.userId,
          ...(key ? { idempotencyKey: key } : {}),
          createdAt: now,
          updatedAt: now,
          version: 1,
          deletedAt: null,
        });
        await this.tasks.create(task);
        await this.listViews.onTaskCreated(task, project);
        if (task.assigneeId !== null) {
          await this.events.publish({
            taskId: task.id,
            projectId: task.projectId,
            typeId: task.typeId ?? null,
            taskTitle: task.title,
            projectName: project.name,
            assigneeId: task.assigneeId,
            status: task.status,
            entityVersion: task.version,
          });
        }
        return taskView(task, project);
      });
    } catch (error) {
      if (!isDuplicate(error) || !key) throw error;
      const existing = await this.tasks.findByIdempotency(actor.userId, key);
      if (!existing) throw error;
      requireUnusedOrLive(existing);
      const owner = await loadProject(this.projects, existing.projectId, actor);
      return taskView(existing, owner);
    }
  }
}

export class UpdateTaskHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
    private readonly types: TypeUsage = anyTypeUsable,
  ) {}
  /** The definitions of the version the task was created with; none for old tasks. */
  private async schemaFields(task: Task): Promise<FieldDefinition[]> {
    if (task.schemaVersion == null || !task.typeId) return [];
    const schema = await this.types.findSchema?.(
      task.typeId,
      task.schemaVersion,
    );
    if (schema === null)
      return fail('SCHEMA_NOT_FOUND', 'Schema version not found');
    return schema?.fields ?? [];
  }
  async execute({ actor, id, input }: UpdateTaskCommand) {
    return this.uow.run(async () => {
      const { task, project } = await loadTask(
        this.projects,
        this.tasks,
        id,
        actor,
      );
      requireActive(project);
      requireTaskEditor(actor, project, task);
      const { version, typeId, schemaVersion, customFields, ...patch } = input;
      if (typeId !== undefined && typeId !== task.typeId)
        fail('TYPE_IMMUTABLE', 'Task type cannot be changed', {
          typeId: task.typeId ?? null,
        });
      checkVersion(task.version, version);
      const locked = await this.projects.lockActiveForTask(project.id, {
        expectedVersion: project.version,
      });
      if (!locked) {
        throw createProjectTaskLockConflictError();
      }
      if (customFields !== undefined) {
        if (schemaVersion !== undefined && schemaVersion !== task.schemaVersion)
          fail('SCHEMA_VERSION_CONFLICT', 'Task fields use another version', {
            currentSchemaVersion: task.schemaVersion ?? null,
          });
        const { values } = applyValuePatch(
          await this.schemaFields(task),
          task.customFields ?? {},
          customFields,
          participantsOf(project),
        );
        task.setCustomFields(values);
      }
      task.update(patch);
      await saveTask(this.tasks, this.clock, task, version);
      await this.listViews.onTaskUpdated(task);
      return taskView(task, project);
    });
  }
}

export class ChangeTaskStatusHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly events: TaskReviewRequestedPublisher,
    private readonly listViews: ListViewProjector = noopListViewProjector,
  ) {}
  async execute({ actor, id, status, version }: ChangeTaskStatusCommand) {
    return this.uow.run(async () => {
      const { task, project } = await loadTask(
        this.projects,
        this.tasks,
        id,
        actor,
      );
      requireActive(project);
      requireTaskEditor(actor, project, task);
      checkVersion(task.version, version);
      const previousStatus = task.status;
      if (!changeTaskStatus(task.status, status))
        return taskView(task, project);
      if (status === 'in_review') {
        const locked = await this.projects.lockManager(
          project.id,
          project.managerId,
        );
        if (!locked) {
          throw createProjectManagerLockConflictError();
        }
      } else {
        const locked = await this.projects.lockActiveForTask(project.id, {
          expectedVersion: project.version,
        });
        if (!locked) {
          throw createProjectTaskLockConflictError();
        }
      }
      task.changeStatus(status);
      await saveTask(this.tasks, this.clock, task, version);
      await this.listViews.onTaskStatusChanged(task, previousStatus);
      if (status === 'in_review') {
        const scopeRevision = await this.projects.nextApprovalRevision(
          project.id,
        );
        await this.events.publish(
          {
            taskId: task.id,
            projectId: task.projectId,
            typeId: task.typeId ?? null,
            taskTitle: task.title,
            projectName: project.name,
            managerId: project.managerId,
          },
          scopeRevision,
        );
      }
      return taskView(task, project);
    });
  }
}

export class AssignTaskHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly events: TaskAssignedPublisher,
    private readonly listViews: ListViewProjector = noopListViewProjector,
  ) {}
  async execute({ actor, id, assigneeId }: AssignTaskCommand) {
    return this.uow.run(async () => {
      const { task, project } = await loadTask(
        this.projects,
        this.tasks,
        id,
        actor,
      );
      requireActive(project);
      if (
        assigneeId !== null &&
        !isParticipant({ userId: assigneeId, permissions: new Set() }, project)
      )
        fail('INVALID_ASSIGNEE', 'Assignee must be a participant');
      if (!canAssignTask(actor, project, task.assigneeId, assigneeId))
        fail('FORBIDDEN', 'Cannot change assignee');
      const previousAssigneeId = task.assigneeId;
      if (previousAssigneeId === assigneeId) {
        return taskView(task, project);
      }
      const locked = await this.projects.lockActiveForTask(project.id, {
        expectedVersion: project.version,
        assigneeId,
      });
      if (!locked) {
        throw createProjectTaskLockConflictError();
      }
      task.assign(assigneeId);
      await saveTask(this.tasks, this.clock, task);
      await this.listViews.onTaskAssigned(task);
      if (assigneeId !== null) {
        await this.events.publish({
          taskId: task.id,
          projectId: task.projectId,
          typeId: task.typeId ?? null,
          taskTitle: task.title,
          projectName: project.name,
          assigneeId,
          ...(previousAssigneeId !== null ? { previousAssigneeId } : {}),
          status: task.status,
          entityVersion: task.version,
        });
      }
      return taskView(task, project);
    });
  }
}

export class DeleteTaskHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
  ) {}
  async execute({ actor, id }: DeleteTaskCommand) {
    return this.uow.run(async () => {
      const { task, project } = await loadTask(
        this.projects,
        this.tasks,
        id,
        actor,
      );
      requireActive(project);
      requireManager(actor, project);
      const locked = await this.projects.lockActiveForTask(project.id, {
        expectedVersion: project.version,
      });
      if (!locked) {
        throw createProjectTaskLockConflictError();
      }
      task.delete(this.clock.now());
      await saveTask(this.tasks, this.clock, task);
      await this.listViews.onTaskDeleted(task);
      return null;
    });
  }
}
