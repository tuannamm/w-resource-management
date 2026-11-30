import type { Actor } from '../actor';
export type { Actor } from '../actor';

/** Only the data needed by access policies; persistence remains outside the domain. */
export interface ProjectAccess {
  managerId: string;
  members: readonly { userId: string }[];
}

export interface TaskAccess {
  assigneeId: string | null;
  reporterId: string;
}

export function isParticipant(actor: Actor, project: ProjectAccess): boolean {
  return (
    actor.userId === project.managerId ||
    project.members.some((member) => member.userId === actor.userId)
  );
}

export function canManageProject(
  actor: Actor,
  project: ProjectAccess,
): boolean {
  return (
    actor.permissions.has('projects:manage-all') ||
    actor.userId === project.managerId
  );
}

export function canSeeProject(actor: Actor, project: ProjectAccess): boolean {
  return (
    actor.permissions.has('projects:read-all') ||
    actor.permissions.has('projects:manage-all') ||
    isParticipant(actor, project)
  );
}

export function canEditTask(
  actor: Actor,
  project: ProjectAccess,
  task: TaskAccess,
): boolean {
  return (
    canManageProject(actor, project) ||
    (isParticipant(actor, project) &&
      (task.assigneeId === actor.userId || task.reporterId === actor.userId))
  );
}

export function canAssignTask(
  actor: Actor,
  project: ProjectAccess,
  currentAssignee: string | null,
  nextAssignee: string | null,
): boolean {
  if (canManageProject(actor, project)) return true;
  if (!isParticipant(actor, project)) return false;
  return (
    (currentAssignee === null && nextAssignee === actor.userId) ||
    (currentAssignee === actor.userId && nextAssignee === null)
  );
}
