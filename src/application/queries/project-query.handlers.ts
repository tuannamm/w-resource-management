import type { ProjectListViewReader } from '../ports/list-views.ports';
import type { ProjectRepository } from '../ports/resource.ports';
import { toProjectListItem } from '../read-models/list-view.mappers';
import { canReadAll, loadProject } from '../resource-support';
import { projectView } from '../resource-view';

import { GetProjectQuery, ListProjectsQuery } from './project.queries';
export class ListProjectsHandler {
  constructor(private readonly projectViews: ProjectListViewReader) {}
  async execute({ actor, filter }: ListProjectsQuery) {
    const result = await this.projectViews.list({
      ...filter,
      ...(canReadAll(actor) ? {} : { participantId: actor.userId }),
    });
    return {
      ...result,
      items: result.items.map((row) => toProjectListItem(row, actor)),
    };
  }
}

export class GetProjectHandler {
  constructor(private readonly projects: ProjectRepository) {}
  async execute({ actor, id }: GetProjectQuery) {
    return projectView(await loadProject(this.projects, id, actor), actor);
  }
}
