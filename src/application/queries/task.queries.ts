import type { Actor } from '../../domain/project/project-access';
import type { TaskStatus } from '../../domain/task/task-status';
import type { PageRequest, TaskFilter } from '../ports/resource.ports';
export class ListTasksQuery {
  constructor(
    readonly actor: Actor,
    readonly projectId: string,
    readonly filter: Omit<TaskFilter, 'scope'>,
  ) {}
}

export class ListMyTasksQuery {
  constructor(
    readonly actor: Actor,
    readonly filter: PageRequest & { status?: TaskStatus },
  ) {}
}

export class GetTaskQuery {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
