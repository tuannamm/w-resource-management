import type { Actor } from '../../domain/project/project-access';
import type { TaskStatus } from '../../domain/task/task-status';
import type { PageInput, TaskFilter } from '../ports/resource.ports';
export class ListTasksQuery {
  constructor(
    readonly actor: Actor,
    readonly projectId: string,
    readonly filter: Omit<TaskFilter, 'projectId' | 'projectIds'>,
  ) {}
}

export class ListMyTasksQuery {
  constructor(
    readonly actor: Actor,
    readonly filter: PageInput & { status?: TaskStatus },
  ) {}
}

export class GetTaskQuery {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
