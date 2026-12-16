import type { Actor } from '../../domain/project/project-access';
import type { ProjectCreate, ProjectPatch } from '../resource-inputs';
export class CreateProjectCommand {
  constructor(
    readonly actor: Actor,
    readonly input: ProjectCreate,
    readonly idempotencyKey?: string,
  ) {}
}

export class UpdateProjectCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly input: ProjectPatch,
  ) {}
}

export class ArchiveProjectCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}

export class RestoreProjectCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}

export class DeleteProjectCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}

export class SetProjectManagerCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly userId: string,
    readonly expectedCurrentManagerId?: string,
  ) {}
}
