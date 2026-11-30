import type { Actor } from '../../domain/project/project-access';
import type { TaskStatus } from '../../domain/task/task-status';
import type { TaskCreate, TaskPatch } from '../resource-inputs';
export class CreateTaskCommand {
  constructor(
    readonly actor: Actor,
    readonly projectId: string,
    readonly input: TaskCreate,
    readonly key?: string,
  ) {}
}

export class UpdateTaskCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly input: TaskPatch,
  ) {}
}

export class ChangeTaskStatusCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly status: TaskStatus,
    readonly version?: number,
  ) {}
}

export class AssignTaskCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly assigneeId: string | null,
  ) {}
}

export class DeleteTaskCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
