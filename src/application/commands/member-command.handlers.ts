import {
  addMember,
  requireActive,
  requireReassignee,
} from '../../domain/project/project';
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
  saveProject,
} from '../resource-support';
import { memberView } from '../resource-view';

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
  ) {}
  async execute({ actor, id, userId, key }: AddProjectMemberCommand) {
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
        await this.events.publish({
          projectId: project.id,
          projectName: project.name,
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
      if (count && !reassignTo)
        return fail('MEMBER_HAS_TASKS', 'Member has open tasks', {
          openTaskCount: count,
        });
      let reassignedTaskCount = reassignTo
        ? await this.tasks.reassignOpen(id, userId, reassignTo, this.clock.now())
        : 0;
      // A retry after membership removal only needs to finish task cleanup.
      if (!isMember) return { reassignedTaskCount };
      project.members = project.members.filter(
        (member) => member.userId !== userId,
      );
      await saveProject(this.projects, this.clock, project);
      // Catch assignments between the first pass and membership removal.
      // An assignment landing after this sweep remains an accepted race (contract h).
      if (reassignTo) {
        reassignedTaskCount += await this.tasks.reassignOpen(
          id,
          userId,
          reassignTo,
          this.clock.now(),
        );
      }
      return { reassignedTaskCount };
    });
  }
}
