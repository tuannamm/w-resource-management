import type { Actor } from '../../domain/project/project-access';
import type { ProjectListViewFilter } from '../ports/list-views.ports';
export class ListProjectsQuery {
  constructor(
    readonly actor: Actor,
    readonly filter: Omit<ProjectListViewFilter, 'participantId'>,
  ) {}
}

export class GetProjectQuery {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
