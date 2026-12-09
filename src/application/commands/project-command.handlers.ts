import type { Project } from '../../domain/project/project';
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
} from '../resource-support';
import { projectView } from '../resource-view';

import {
  ArchiveProjectCommand,
  CreateProjectCommand,
  DeleteProjectCommand,
  RestoreProjectCommand,
  SetProjectManagerCommand,
  UpdateProjectCommand,
} from './project.commands';
function budgetMinutesOf(hours: number): number {
  const minutes = Math.round(hours * 60);
  if (!Number.isFinite(hours) || minutes <= 0 || minutes % 15 !== 0)
    fail('VALIDATION_ERROR', 'Budget must be a positive multiple of 0.25 hours');
  return minutes;
}
export class CreateProjectHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
    private readonly authz: AuthorizationCheckerPort = allowNonSeniorManagerChecker,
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
      budgetHours !== undefined ? budgetMinutesOf(budgetHours) : undefined;
    if (input.managerId) {
      await requireNotSeniorManager(this.authz, input.managerId);
    }
    try {
      return await this.uow.run(async () => {
        const now = this.clock.now();
        const project: Project = {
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
        };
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
      Object.assign(project, patch);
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
      const status = 'archived';
      const project = await loadProject(this.projects, id, actor);
      if (project.status === status)
        fail('PROJECT_ARCHIVED', 'Invalid project status');
      project.status = status;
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
      const status = 'active';
      const project = await loadProject(this.projects, id, actor);
      if (project.status === status)
        fail('PROJECT_NOT_ARCHIVED', 'Invalid project status');
      project.status = status;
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
      if (project.status !== 'archived')
        fail('PROJECT_NOT_ARCHIVED', 'Project must be archived');
      project.deletedAt = this.clock.now();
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
  async execute({ actor, id, userId }: SetProjectManagerCommand) {
    const candidateProject = await loadProject(this.projects, id, actor);
    requireActive(candidateProject);
    await requireNotSeniorManager(this.authz, userId);
    return this.uow.run(async () => {
      const project = await loadProject(this.projects, id, actor);
      const previousManagerId = project.managerId;
      if (!setManager(project, userId, actor.userId, this.clock.now()))
        return projectView(project, actor);
      await saveProject(this.projects, this.clock, project);
      await this.listViews.onProjectManagerChanged(project);
      const scopeRevision = await this.projects.nextApprovalRevision(
        project.id,
      );
      await this.events.publish(
        {
          projectId: project.id,
          projectName: project.name,
          previousManagerId,
          managerId: project.managerId,
        },
        scopeRevision,
      );
      return projectView(project, actor);
    });
  }
}
