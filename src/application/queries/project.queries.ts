import type { Actor } from '../../domain/project/project-access';
import type { ProjectFilter } from '../ports/resource.ports';
export class ListProjectsQuery {
  constructor(
    readonly actor: Actor,
    readonly filter: Omit<ProjectFilter, 'participantId'>,
  ) {}
}

export class GetProjectQuery {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
