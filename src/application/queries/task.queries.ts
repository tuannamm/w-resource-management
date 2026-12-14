import type { Actor } from '../../domain/project/project-access';
import type { TaskStatus } from '../../domain/task/task-status';
import type { TaskListViewFilter } from '../ports/list-views.ports';
import type { PageRequest } from '../ports/resource.ports';
export class ListTasksQuery {
  constructor(
    readonly actor: Actor,
    readonly projectId: string,
    readonly filter: Omit<TaskListViewFilter, 'scope'>,
  ) {}
}

export class ListMyTasksQuery {
  constructor(
    readonly actor: Actor,
    readonly filter: PageRequest & { status?: TaskStatus; typeId?: string },
  ) {}
}

export class GetTaskQuery {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}

export class GetTaskCustomFieldsBatchQuery {
  constructor(
    readonly actor: Actor,
    readonly taskIds: readonly string[],
  ) {}
}
