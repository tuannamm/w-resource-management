import type { Page, PageRequest } from '@lib-infrastructure/pagination';
import type { Actor } from '../../domain/project/project-access';
import type { ProjectRepository } from '../../application/ports/resource.ports';
import { loadProject } from '../../application/resource-support';

export interface ActivityFilters extends PageRequest {
  projectId?: string;
  actorId?: string;
  targetType?: string;
  targetId?: string;
  type?: string;
  action?: string;
  kind?: 'defined' | 'undefined';
  from?: string;
  to?: string;
}
export interface ActivityLogClient {
  list(input: ActivityFilters): Promise<Page<unknown>>;
}
export class ListProjectActivitiesHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly activity: ActivityLogClient,
  ) {}
  async execute(
    actor: Actor,
    input: Omit<ActivityFilters, 'kind' | 'projectId'> & { projectId: string },
  ) {
    await loadProject(this.projects, input.projectId, actor);
    return this.activity.list({
      ...input,
      projectId: input.projectId,
      kind: 'defined',
    });
  }
}
