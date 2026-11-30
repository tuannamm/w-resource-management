import type { Actor } from '../../domain/project/project-access';
export class ListMembersQuery {
  constructor(
    readonly actor: Actor,
    readonly id: string,
  ) {}
}
