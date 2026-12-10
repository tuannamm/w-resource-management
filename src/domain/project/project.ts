import { copyState } from '../snapshot';
import { DomainError } from '../errors/domain-error';

export interface ProjectMember {
  readonly userId: string;
  readonly addedBy: string;
  readonly addedAt: string;
  readonly idempotencyKey?: string;
}

export interface ProjectState {
  id: string;
  key: string;
  name: string;
  description?: string;
  status: 'active' | 'archived';
  managerId: string;
  approvalRevision?: number;
  managerAssignedBy: string;
  managerAssignedAt: string;
  members: readonly ProjectMember[];
  startDate?: string;
  endDate?: string;
  /** Hour budget in minutes; optional, set at creation and never changed. */
  budgetMinutes?: number;
  /** Minutes of approved timesheets. Mutated only by the budget repository. */
  consumedMinutes?: number;
  /** Minutes held for timesheets being approved. Mutated only by the budget repository. */
  reservedMinutes?: number;
  createdBy: string;
  readonly idempotencyKey?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  deletedAt: string | null;
}

export class Project {
  declare readonly id: string;
  declare readonly key: string;
  declare readonly name: string;
  declare readonly description?: string;
  declare readonly status: 'active' | 'archived';
  declare readonly managerId: string;
  declare readonly approvalRevision?: number;
  declare readonly managerAssignedBy: string;
  declare readonly managerAssignedAt: string;
  declare readonly members: readonly ProjectMember[];
  declare readonly startDate?: string;
  declare readonly endDate?: string;
  declare readonly budgetMinutes?: number;
  declare readonly consumedMinutes?: number;
  declare readonly reservedMinutes?: number;
  declare readonly createdBy: string;
  declare readonly idempotencyKey?: string;
  declare readonly createdAt: string;
  declare readonly updatedAt: string;
  declare readonly version: number;
  declare readonly deletedAt: string | null;

  private constructor(state: ProjectState) {
    Object.assign(this, copyState(state));
  }
  static reconstitute(state: ProjectState): Project {
    return new Project(state);
  }
  static create(state: ProjectState): Project {
    Project.requireDates(state.startDate, state.endDate);
    return new Project(state);
  }
  toSnapshot(): ProjectState {
    return copyState({ ...this });
  }

  requireActive(): void {
    requireActive(this);
  }
  addMember(
    userId: string,
    actorId: string,
    now: string,
    idempotencyKey?: string,
  ): ProjectMember {
    requireActive(this);
    const existing = this.members.find((member) => member.userId === userId);
    if (
      idempotencyKey &&
      existing?.idempotencyKey === idempotencyKey &&
      existing.addedBy === actorId
    )
      return existing;
    if (this.managerId === userId || existing)
      throw new DomainError(
        'MEMBER_EXISTS',
        'User is already a project participant',
      );
    const member = {
      userId,
      addedBy: actorId,
      addedAt: now,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };
    Object.assign(this, { members: [...this.members, member] });
    return member;
  }
  setManager(userId: string, actorId: string, now: string): boolean {
    requireActive(this);
    if (this.managerId === userId) return false;
    // A manager cannot also appear in members; the previous manager becomes a member.
    Object.assign(this, {
      members: [
        ...this.members.filter((member) => member.userId !== userId),
        { userId: this.managerId, addedBy: actorId, addedAt: now },
      ],
      managerId: userId,
      managerAssignedBy: actorId,
      managerAssignedAt: now,
    });
    return true;
  }
  removeMember(userId: string): void {
    requireMember(this, userId);
    Object.assign(this, {
      members: this.members.filter((member) => member.userId !== userId),
    });
  }
  update(
    patch: Partial<
      Pick<ProjectState, 'name' | 'description' | 'startDate' | 'endDate'>
    >,
  ): void {
    requireActive(this);
    Project.requireDates(
      patch.startDate ?? this.startDate,
      patch.endDate ?? this.endDate,
    );
    Object.assign(this, patch);
  }
  archive(): void {
    if (this.status === 'archived')
      throw new DomainError('PROJECT_ARCHIVED', 'Invalid project status');
    Object.assign(this, { status: 'archived' });
  }
  restore(): void {
    if (this.status === 'active')
      throw new DomainError('PROJECT_NOT_ARCHIVED', 'Invalid project status');
    Object.assign(this, { status: 'active' });
  }
  delete(now: string): void {
    if (this.status !== 'archived')
      throw new DomainError('PROJECT_NOT_ARCHIVED', 'Project must be archived');
    Object.assign(this, { deletedAt: now });
  }
  advanceVersion(now: string): void {
    Object.assign(this, { version: this.version + 1, updatedAt: now });
  }
  static requireDates(startDate?: string, endDate?: string): void {
    if (startDate && endDate && endDate < startDate)
      throw new DomainError(
        'VALIDATION_ERROR',
        'End date must not precede start date',
        { fields: ['endDate'] },
      );
  }
  static budgetMinutesOf(hours: number): number {
    const minutes = Math.round(hours * 60);
    if (!Number.isFinite(hours) || minutes <= 0 || minutes % 15 !== 0)
      throw new DomainError(
        'VALIDATION_ERROR',
        'Budget must be a positive multiple of 0.25 hours',
      );
    return minutes;
  }
  canReserve(minutes: number): boolean {
    return (
      this.budgetMinutes == null ||
      (this.consumedMinutes ?? 0) + (this.reservedMinutes ?? 0) + minutes <=
        this.budgetMinutes
    );
  }
  reserveBudget(minutes: number): boolean {
    if (
      !Number.isSafeInteger(minutes) ||
      minutes <= 0 ||
      !this.canReserve(minutes)
    )
      return false;
    Object.assign(this, {
      reservedMinutes: (this.reservedMinutes ?? 0) + minutes,
    });
    return true;
  }
  releaseBudget(minutes: number): boolean {
    if (
      !Number.isSafeInteger(minutes) ||
      minutes < 0 ||
      minutes > (this.reservedMinutes ?? 0)
    )
      return false;
    Object.assign(this, {
      reservedMinutes: (this.reservedMinutes ?? 0) - minutes,
    });
    return true;
  }
  commitBudget(minutes: number, held = true): boolean {
    if (
      !Number.isSafeInteger(minutes) ||
      (held && (minutes < 0 || minutes > (this.reservedMinutes ?? 0)))
    )
      return false;
    Object.assign(this, {
      consumedMinutes: Math.max(0, (this.consumedMinutes ?? 0) + minutes),
      ...(held
        ? { reservedMinutes: (this.reservedMinutes ?? 0) - minutes }
        : {}),
    });
    return true;
  }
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
  return project.addMember(userId, actorId, now, idempotencyKey);
}

export function setManager(
  project: Project,
  userId: string,
  actorId: string,
  now: string,
): boolean {
  return project.setManager(userId, actorId, now);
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
