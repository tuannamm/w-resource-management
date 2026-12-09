import { DomainError } from '../errors/domain-error';

export interface ProjectMember {
  userId: string;
  addedBy: string;
  addedAt: string;
  idempotencyKey?: string;
}

export interface Project {
  id: string;
  key: string;
  name: string;
  description?: string;
  status: 'active' | 'archived';
  managerId: string;
  approvalRevision?: number;
  managerAssignedBy: string;
  managerAssignedAt: string;
  members: ProjectMember[];
  startDate?: string;
  endDate?: string;
  /** Hour budget in minutes; optional, set at creation and never changed. */
  budgetMinutes?: number;
  /** Minutes of approved timesheets. Mutated only by the budget repository. */
  consumedMinutes?: number;
  /** Minutes held for timesheets being approved. Mutated only by the budget repository. */
  reservedMinutes?: number;
  createdBy: string;
  idempotencyKey?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  deletedAt: string | null;
}

export function requireActive(project: Project): void {
  if (project.status !== 'active')
    throw new DomainError('PROJECT_ARCHIVED', 'Project is archived');
}

export function addMember(
  project: Project,
  userId: string,
  actorId: string,
  now: string,
  idempotencyKey?: string,
): ProjectMember {
  requireActive(project);
  const existing = project.members.find((member) => member.userId === userId);
  if (
    idempotencyKey &&
    existing?.idempotencyKey === idempotencyKey &&
    existing.addedBy === actorId
  )
    return existing;
  if (
    project.managerId === userId ||
    project.members.some((member) => member.userId === userId)
  ) {
    throw new DomainError(
      'MEMBER_EXISTS',
      'User is already a project participant',
    );
  }
  const member = {
    userId,
    addedBy: actorId,
    addedAt: now,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
  project.members.push(member);
  return member;
}

export function setManager(
  project: Project,
  userId: string,
  actorId: string,
  now: string,
): boolean {
  requireActive(project);
  if (project.managerId === userId) return false;
  // A manager cannot also appear in members; the previous manager becomes a member.
  project.members = project.members.filter(
    (member) => member.userId !== userId,
  );
  project.members.push({
    userId: project.managerId,
    addedBy: actorId,
    addedAt: now,
  });
  project.managerId = userId;
  project.managerAssignedBy = actorId;
  project.managerAssignedAt = now;
  return true;
}

export function requireMember(project: Project, userId: string): void {
  requireActive(project);
  if (project.managerId === userId)
    throw new DomainError(
      'MANAGER_NOT_REMOVABLE',
      'Cannot remove project manager',
    );
  if (!project.members.some((member) => member.userId === userId))
    throw new DomainError('MEMBER_NOT_FOUND', 'Member not found');
}

export function requireReassignee(
  project: Project,
  userId: string,
  targetId: string,
): void {
  if (
    userId === targetId ||
    (userId !== project.managerId &&
      !project.members.some((member) => member.userId === userId))
  ) {
    throw new DomainError(
      'INVALID_REASSIGNEE',
      'Reassignee must be another project participant',
    );
  }
}
