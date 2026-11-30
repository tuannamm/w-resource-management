import type { ProjectRepository } from '../ports/resource.ports';
import { loadProject } from '../resource-support';
import { memberView } from '../resource-view';

import { ListMembersQuery } from './member.queries';
export class ListMembersHandler {
  constructor(private readonly projects: ProjectRepository) {}
  async execute({ actor, id }: ListMembersQuery) {
    const project = await loadProject(this.projects, id, actor);
    return {
      items: [
        memberView(
          {
            userId: project.managerId,
            addedBy: project.managerAssignedBy,
            addedAt: project.managerAssignedAt,
          },
          'manager',
        ),
        ...project.members.map((member) => memberView(member, 'member')),
      ],
    };
  }
}
