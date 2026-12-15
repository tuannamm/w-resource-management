import { copyState } from '../snapshot';
import { DomainError } from '../errors/domain-error';
import type { Actor } from '../actor';

export type ProjectStatus = 'active' | 'submitted' | 'completed' | 'archived';
export interface ProjectReadinessReason {
  code: 'NO_TASKS' | 'TASK_NOT_DONE' | 'WEEK_NOT_APPROVED' | 'APPROVAL_PENDING';
  taskId?: string;
  key?: string;
  weekStart?: string;
  status?: string;
  requestId?: string;
  subjectType?: string;
  subjectId?: string;
}
export interface ProjectReadinessFacts {
  tasks: readonly { id: string; key: string; status: string }[];
  weeks: readonly { weekStart: string; status: string }[];
  pendingApprovals: readonly {
    subjectType: string;
    subjectId: string;
    requestId?: string;
  }[];
}
/** Set when the system, not a reviewer, decided the outcome. */
export const PROJECT_DECISION_REASON_CODES = [
  'SETTLEMENT_FAILED',
  'APPROVAL_REJECTED',
  'APPROVAL_EXPIRED',
  'SELF_APPROVAL_NOT_ALLOWED',
] as const;
export type ProjectDecisionReasonCode =
  (typeof PROJECT_DECISION_REASON_CODES)[number];
export interface ProjectDecision {
  reasonCode?: ProjectDecisionReasonCode;
  by: string;
  at: string;
  note?: string;
  decision: 'approved' | 'rejected';
}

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
  status: ProjectStatus;
  reviewRound?: number;
  submittedAt?: string;
  submittedBy?: string;
  decision?: ProjectDecision;
  statusBeforeArchive?: 'active' | 'completed';
  currentApprovalRequestId?: string;
  decidedRequestIds?: readonly string[];
  reservationRequestId?: string;
  taskLockSeq?: number;
  managerLockSeq?: number;
  writeLockSeq?: number;
  /** Absent only on data created before types existed. */
  typeId?: string;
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
  declare readonly status: ProjectStatus;
  declare readonly reviewRound: number;
  declare readonly submittedAt?: string;
  declare readonly submittedBy?: string;
  declare readonly decision?: ProjectDecision;
  declare readonly statusBeforeArchive?: 'active' | 'completed';
  declare readonly currentApprovalRequestId?: string;
  declare readonly decidedRequestIds?: readonly string[];
  declare readonly reservationRequestId?: string;
  readonly #lockSnapshot: Pick<
    ProjectState,
    'taskLockSeq' | 'managerLockSeq' | 'writeLockSeq'
  >;
  readonly #persistedStatus: ProjectStatus;
  declare readonly typeId?: string;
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
    this.#persistedStatus = state.status;
    const { taskLockSeq, managerLockSeq, writeLockSeq, ...fields } = state;
    this.#lockSnapshot = { taskLockSeq, managerLockSeq, writeLockSeq };
    Object.assign(this, { reviewRound: 0 }, copyState(fields));
  }
  get persistedStatus(): ProjectStatus {
    return this.#persistedStatus;
  }
  get lockSnapshot() {
    return { ...this.#lockSnapshot };
  }
  static reconstitute(state: ProjectState): Project {
    return new Project(state);
  }
  static create(state: ProjectState): Project {
    Project.requireDates(state.startDate, state.endDate);
    return new Project(state);
  }
  toSnapshot(): ProjectState {
    return copyState({
      ...this,
      ...(this.#lockSnapshot.taskLockSeq !== undefined
        ? { taskLockSeq: this.#lockSnapshot.taskLockSeq }
        : {}),
      ...(this.#lockSnapshot.managerLockSeq !== undefined
        ? { managerLockSeq: this.#lockSnapshot.managerLockSeq }
        : {}),
      ...(this.#lockSnapshot.writeLockSeq !== undefined
        ? { writeLockSeq: this.#lockSnapshot.writeLockSeq }
        : {}),
    });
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
      Pick<
        ProjectState,
        'name' | 'description' | 'startDate' | 'endDate' | 'typeId'
      >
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
    if (this.status === 'submitted')
      throw new DomainError(
        'PROJECT_LOCKED',
        'Submitted project cannot be archived',
      );
    Object.assign(this, {
      statusBeforeArchive: this.status,
      status: 'archived',
    });
  }
  restore(): void {
    if (this.status !== 'archived')
      throw new DomainError('PROJECT_NOT_ARCHIVED', 'Invalid project status');
    Object.assign(this, { status: this.statusBeforeArchive ?? 'active' });
  }
  static readinessReasons(
    facts: ProjectReadinessFacts,
  ): ProjectReadinessReason[] {
    const reasons: ProjectReadinessReason[] = [];
    if (!facts.tasks.length) reasons.push({ code: 'NO_TASKS' });
    for (const task of facts.tasks)
      if (task.status !== 'done')
        reasons.push({
          code: 'TASK_NOT_DONE',
          taskId: task.id,
          key: task.key,
          status: task.status,
        });
    for (const week of facts.weeks)
      if (week.status !== 'approved')
        reasons.push({ code: 'WEEK_NOT_APPROVED', ...week });
    for (const approval of facts.pendingApprovals)
      reasons.push({ code: 'APPROVAL_PENDING', ...approval });
    return reasons;
  }
  submit(actor: Actor, facts: ProjectReadinessFacts, now: string): void {
    requireActive(this);
    if (actor.userId !== this.managerId)
      throw new DomainError(
        'NOT_PROJECT_MANAGER',
        'Only the project manager can submit a project',
      );
    // A senior manager's own request would be auto-approved without any review.
    if (actor.permissions.has('approvals:decide'))
      throw new DomainError(
        'SENIOR_MANAGER_NOT_ALLOWED',
        'A senior manager cannot submit a project as its manager',
      );
    const reasons = Project.readinessReasons(facts);
    if (reasons.length)
      throw new DomainError(
        'PROJECT_NOT_READY',
        'Project is not ready for submission',
        { reasons },
      );
    Object.assign(this, {
      status: 'submitted',
      reviewRound: this.reviewRound + 1,
      submittedAt: now,
      submittedBy: actor.userId,
    });
    delete (this as { currentApprovalRequestId?: string })
      .currentApprovalRequestId;
    delete (this as { reservationRequestId?: string }).reservationRequestId;
  }
  requireReview(round: number): void {
    if (this.status === 'completed')
      throw new DomainError(
        'PROJECT_COMPLETED',
        'Completed project is read only',
      );
    if (this.status !== 'submitted' || this.reviewRound !== round)
      throw new DomainError(
        'PROJECT_NOT_SUBMITTED',
        'Project is not in this review round',
      );
  }
  markReviewApproved(
    round: number,
    by: string,
    at: string,
    note?: string,
  ): void {
    this.requireReview(round);
    Object.assign(this, {
      status: 'completed',
      decision: { by, at, note, decision: 'approved' },
    });
  }
  markReviewRejected(
    round: number,
    by: string,
    at: string,
    reason: string,
    reasonCode?: ProjectDecisionReasonCode,
  ): void {
    this.requireReview(round);
    if (!reason.trim())
      throw new DomainError('VALIDATION_ERROR', 'Rejection reason is required');
    Object.assign(this, {
      status: 'active',
      decision: {
        by,
        at,
        note: reason,
        decision: 'rejected',
        ...(reasonCode ? { reasonCode } : {}),
      },
    });
  }
  returnFromReview(round: number): void {
    this.requireReview(round);
    Object.assign(this, { status: 'active' });
    delete (this as { decision?: unknown }).decision;
  }
  recordDecision(requestId: string): void {
    Object.assign(this, {
      decidedRequestIds: [...(this.decidedRequestIds ?? []), requestId],
    });
    delete (this as { currentApprovalRequestId?: string })
      .currentApprovalRequestId;
    delete (this as { reservationRequestId?: string }).reservationRequestId;
  }
  delete(now: string): void {
    if (
      this.status === 'completed' ||
      (this.status === 'archived' && this.statusBeforeArchive === 'completed')
    )
      throw new DomainError(
        'PROJECT_COMPLETED',
        'Completed project cannot be deleted',
      );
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

/**
 * The one place that names why a project refuses writes: archived projects
 * keep their own code, PROJECT_LOCKED means under review or completed.
 */
export function projectNotActive(status?: string): DomainError {
  return status === 'archived'
    ? new DomainError('PROJECT_ARCHIVED', 'Project is archived')
    : new DomainError('PROJECT_LOCKED', 'Project is not active');
}

export function requireActive(project: { status: ProjectStatus }): void {
  if (project.status !== 'active') throw projectNotActive(project.status);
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
