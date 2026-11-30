import type { ProjectRepository } from '../ports/resource.ports';
import { canReadAll, loadProject } from '../resource-support';
import { projectView } from '../resource-view';

import { GetProjectQuery, ListProjectsQuery } from './project.queries';
export class ListProjectsHandler {
  constructor(private readonly projects: ProjectRepository) {}
  async execute({ actor, filter }: ListProjectsQuery) {
    const result = await this.projects.list({
      ...filter,
      ...(canReadAll(actor) ? {} : { participantId: actor.userId }),
    });
    return {
      ...result,
      items: result.items.map((project) => projectView(project, actor)),
    };
  }
}

export class GetProjectHandler {
  constructor(private readonly projects: ProjectRepository) {}
  async execute({ actor, id }: GetProjectQuery) {
    return projectView(await loadProject(this.projects, id, actor), actor);
  }
}
