import { Project } from '../../domain/project/project';
import { requireActive, setManager } from '../../domain/project/project';
import {
  allowNonSeniorManagerChecker,
  type AuthorizationCheckerPort,
} from '../ports/authorization.ports';
import {
  noopListViewProjector,
  type ListViewProjector,
} from '../ports/list-views.ports';
import type {
  Clock,
  IdGenerator,
  ProjectRepository,
} from '../ports/resource.ports';
import { anyTypeUsable, type TypeUsage } from '../ports/type.ports';
import type {
  ProjectManagerChangedPublisher,
  TransactionRunner,
} from '../ports/task-completion.ports';
import {
  checkDates,
  checkVersion,
  fail,
  isDuplicate,
  loadProject,
  requireManager,
  requireNotSeniorManager,
  requireUnusedOrLive,
  saveProject,
  useType,
} from '../resource-support';
import { projectView } from '../resource-view';
import { projectRow } from '../facts/resource-facts';

import {
  ArchiveProjectCommand,
  CreateProjectCommand,
  DeleteProjectCommand,
  RestoreProjectCommand,
  SetProjectManagerCommand,
  UpdateProjectCommand,
} from './project.commands';
export class CreateProjectHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
    private readonly authz: AuthorizationCheckerPort = allowNonSeniorManagerChecker,
    private readonly types: TypeUsage = anyTypeUsable,
  ) {}
  async execute({ actor, input, idempotencyKey }: CreateProjectCommand) {
    if (idempotencyKey) {
      const existing = await this.projects.findByIdempotency(
        actor.userId,
        idempotencyKey,
      );
      if (existing) return projectView(requireUnusedOrLive(existing), actor);
    }
    checkDates(input.startDate, input.endDate);
    const { budgetHours, ...fields } = input;
    const budgetMinutes =
      budgetHours !== undefined
        ? Project.budgetMinutesOf(budgetHours)
        : undefined;
    if (input.managerId) {
      await requireNotSeniorManager(this.authz, input.managerId);
    }
    try {
      return await this.uow.run(async () => {
        await useType(this.types, input.typeId);
        const now = this.clock.now();
        const project = Project.create({
          ...fields,
          ...(budgetMinutes !== undefined ? { budgetMinutes } : {}),
          consumedMinutes: 0,
          reservedMinutes: 0,
          id: this.ids.next(),
          status: 'active',
          approvalRevision: 0,
          managerAssignedBy: actor.userId,
          managerAssignedAt: now,
          members: [],
          createdBy: actor.userId,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          createdAt: now,
          updatedAt: now,
          version: 1,
          deletedAt: null,
        });
        await this.projects.create(project);
        await this.listViews.onProjectCreated(project);
        return projectView(project, actor);
      });
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      if (idempotencyKey) {
        const existing = await this.projects.findByIdempotency(
          actor.userId,
          idempotencyKey,
        );
        if (existing) return projectView(requireUnusedOrLive(existing), actor);
      }
      return fail('PROJECT_KEY_CONFLICT', 'Project key already exists');
    }
  }
}

export class UpdateProjectHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
    private readonly types: TypeUsage = anyTypeUsable,
  ) {}
  async execute({ actor, id, input }: UpdateProjectCommand) {
    return this.uow.run(async () => {
      const project = await loadProject(this.projects, id, actor);
      requireManager(actor, project);
      requireActive(project);
      checkVersion(project.version, input.version);
      const previousName = project.name;
      const { version, ...patch } = input;
      checkDates(
        patch.startDate ?? project.startDate,
        patch.endDate ?? project.endDate,
      );
      if (patch.typeId && patch.typeId !== project.typeId)
        await useType(this.types, patch.typeId);
      project.update(patch);
      await saveProject(this.projects, this.clock, project, version);
      await this.listViews.onProjectUpdated(project, previousName);
      return projectView(project, actor);
    });
  }
}

export class ArchiveProjectHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
  ) {}
  async execute({ actor, id }: ArchiveProjectCommand) {
    return this.uow.run(async () => {
      const project = await loadProject(this.projects, id, actor);
      project.archive();
      await saveProject(this.projects, this.clock, project);
      await this.listViews.onProjectStatusChanged(project);
      return projectView(project, actor);
    });
  }
}

export class RestoreProjectHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
  ) {}
  async execute({ actor, id }: RestoreProjectCommand) {
    return this.uow.run(async () => {
      const project = await loadProject(this.projects, id, actor);
      project.restore();
      await saveProject(this.projects, this.clock, project);
      await this.listViews.onProjectStatusChanged(project);
      return projectView(project, actor);
    });
  }
}

export class DeleteProjectHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
  ) {}
  async execute({ actor, id }: DeleteProjectCommand) {
    return this.uow.run(async () => {
      const project = await loadProject(this.projects, id, actor);
      project.delete(this.clock.now());
      await saveProject(this.projects, this.clock, project);
      await this.listViews.onProjectDeleted(project.id);
      return null;
    });
  }
}

export class SetProjectManagerHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly events: ProjectManagerChangedPublisher,
    private readonly listViews: ListViewProjector = noopListViewProjector,
    private readonly authz: AuthorizationCheckerPort = allowNonSeniorManagerChecker,
  ) {}
  async execute({
    actor,
    id,
    userId,
    expectedCurrentManagerId,
  }: SetProjectManagerCommand) {
    return this.uow.run(async () => {
      const project = await loadProject(this.projects, id, actor);
      const previousManagerId = project.managerId;
      const guarded = expectedCurrentManagerId !== undefined;
      if (guarded && previousManagerId === userId)
        return {
          ...projectView(project, actor),
          previousManagerId: expectedCurrentManagerId,
          alreadyDone: true,
        };
      if (guarded && previousManagerId !== expectedCurrentManagerId)
        fail('MANAGER_CHANGED', 'Project manager has changed');
      requireActive(project);
      await requireNotSeniorManager(this.authz, userId);
      if (
        guarded &&
        !project.members.some((member) => member.userId === userId)
      )
        fail('MEMBER_NOT_FOUND', 'New manager must be a project member');
      if (!setManager(project, userId, actor.userId, this.clock.now()))
        return projectView(project, actor);
      await saveProject(this.projects, this.clock, project);
      await this.listViews.onProjectManagerChanged(project);
      const scopeRevision = await this.projects.nextApprovalRevision(
        project.id,
      );
      await this.events.publish(
        {
          ...projectRow(project),
          previousManagerId,
        },
        scopeRevision,
      );
      return {
        ...projectView(project, actor),
        ...(guarded ? { previousManagerId, alreadyDone: false } : {}),
      };
    });
  }
}
