import type { Actor } from '../../domain/project/project-access';
export class AddProjectMemberCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly userId: string,
    readonly key?: string,
  ) {}
}

export class RemoveProjectMemberCommand {
  constructor(
    readonly actor: Actor,
    readonly id: string,
    readonly userId: string,
    readonly reassignTo?: string,
  ) {}
}
