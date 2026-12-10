import {
  addMember,
  projectNotActive,
  requireActive,
  requireReassignee,
} from '../../domain/project/project';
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
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type {
  ProjectMemberAddedPublisher,
  TransactionRunner,
} from '../ports/task-completion.ports';
import {
  fail,
  loadProject,
  requireManager,
  requireNotSeniorManager,
  saveProject,
} from '../resource-support';
import { memberView } from '../resource-view';
import { projectRow } from '../facts/resource-facts';

import {
  AddProjectMemberCommand,
  RemoveProjectMemberCommand,
} from './member.commands';
export class AddProjectMemberHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly events: ProjectMemberAddedPublisher,
    private readonly listViews: ListViewProjector = noopListViewProjector,
    private readonly authz: AuthorizationCheckerPort = allowNonSeniorManagerChecker,
  ) {}
  async execute({ actor, id, userId, key }: AddProjectMemberCommand) {
    const candidateProject = await loadProject(this.projects, id, actor);
    requireManager(actor, candidateProject);
    requireActive(candidateProject);
    const idempotentPrior = candidateProject.members.find(
      (member) => member.userId === userId,
    );
    if (!(
      key &&
      idempotentPrior?.idempotencyKey === key &&
      idempotentPrior.addedBy === actor.userId
    )) {
      await requireNotSeniorManager(this.authz, userId);
    }
    return this.uow.run(async () => {
      const project = await loadProject(this.projects, id, actor);
      requireManager(actor, project);
      const prior = project.members.find((member) => member.userId === userId);
      const member = addMember(
        project,
        userId,
        actor.userId,
        this.clock.now(),
        key,
      );
      if (member !== prior) {
        await saveProject(this.projects, this.clock, project);
        await this.listViews.onProjectParticipantsChanged(project);
        await this.events.publish({
          ...projectRow(project),
          userId: member.userId,
        });
      }
      return memberView(member, 'member');
    });
  }
}

export class RemoveProjectMemberHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
    private readonly uow: TransactionRunner,
    private readonly listViews: ListViewProjector = noopListViewProjector,
  ) {}
  async execute({ actor, id, userId, reassignTo }: RemoveProjectMemberCommand) {
    return this.uow.run(async () => {
      const project = await loadProject(this.projects, id, actor);
      requireManager(actor, project);
      requireActive(project);
      if (project.managerId === userId)
        return fail('MANAGER_NOT_REMOVABLE', 'Cannot remove project manager');
      const isMember = project.members.some(
        (member) => member.userId === userId,
      );
      const count = await this.tasks.countOpen(id, userId);
      if (!isMember && count === 0)
        return fail('MEMBER_NOT_FOUND', 'Member not found');
      if (reassignTo !== undefined)
        requireReassignee(project, reassignTo, userId);
      if (
        !isMember &&
        !(await this.projects.lockActiveForTask(project.id, {
          expectedVersion: project.version,
        }))
      )
        throw projectNotActive((await this.projects.find(id))?.status);
      if (count && !reassignTo)
        return fail('MEMBER_HAS_TASKS', 'Member has open tasks', {
          openTaskCount: count,
        });
      let reassignedTaskCount = 0;
      if (reassignTo) {
        const reassignedAt = this.clock.now();
        reassignedTaskCount = await this.tasks.reassignOpen(
          id,
          userId,
          reassignTo,
          reassignedAt,
        );
        if (reassignedTaskCount > 0) {
          await this.listViews.onOpenTasksReassigned({
            projectId: id,
            previousAssigneeId: userId,
            newAssigneeId: reassignTo,
            updatedAt: reassignedAt,
          });
        }
      }
      // A retry after membership removal only needs to finish task cleanup.
      if (!isMember) return { reassignedTaskCount };
      project.removeMember(userId);
      await saveProject(this.projects, this.clock, project);
      await this.listViews.onProjectParticipantsChanged(project);
      // Catch assignments between the first pass and membership removal.
      // An assignment landing after this sweep remains an accepted race (contract h).
      if (reassignTo) {
        const sweepAt = this.clock.now();
        const sweepCount = await this.tasks.reassignOpen(
          id,
          userId,
          reassignTo,
          sweepAt,
        );
        if (sweepCount > 0) {
          reassignedTaskCount += sweepCount;
          await this.listViews.onOpenTasksReassigned({
            projectId: id,
            previousAssigneeId: userId,
            newAssigneeId: reassignTo,
            updatedAt: sweepAt,
          });
        }
      }
      return { reassignedTaskCount };
    });
  }
}
