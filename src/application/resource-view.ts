import type { Project } from '../domain/project/project';
import type { Actor } from '../domain/project/project-access';
import type { Task } from '../domain/task/task';
import { projectParticipantIds } from './read-models/list-view.mappers';
/** Clients always see reasonCode; null means a person made the decision. */
export function decisionView(decision: Project['decision'] | null) {
  return decision
    ? { ...decision, reasonCode: decision.reasonCode ?? null }
    : null;
}

export function projectView(project: Project, actor: Actor) {
  const {
    approvalRevision: _approvalRevision,
    reservationRequestId: _reservationRequestId,
    decidedRequestIds: _decidedRequestIds,
    idempotencyKey: _key,
    members,
    deletedAt: _deleted,
    managerAssignedBy: _assignedBy,
    managerAssignedAt: _assignedAt,
    ...rest
  } = project;
  return {
    ...rest,
    typeId: project.typeId ?? null,
    reviewRound: project.reviewRound,
    submittedAt: project.submittedAt ?? null,
    submittedBy: project.submittedBy ?? null,
    decision: decisionView(project.decision),
    statusBeforeArchive: project.statusBeforeArchive ?? null,
    currentApprovalRequestId: project.currentApprovalRequestId ?? null,
    budgetMinutes: project.budgetMinutes ?? null,
    consumedMinutes: project.consumedMinutes ?? 0,
    reservedMinutes: project.reservedMinutes ?? 0,
    memberCount: projectParticipantIds(project).length,
    myRole:
      actor.userId === project.managerId
        ? 'manager'
        : members.some((m) => m.userId === actor.userId)
          ? 'member'
          : null,
  };
}
export function taskView(task: Task, project: Project) {
  const {
    idempotencyKey: _key,
    createdBy: _createdBy,
    deletedAt: _deleted,
    ...rest
  } = task;
  return {
    ...rest,
    typeId: task.typeId ?? null,
    schemaVersion: task.schemaVersion ?? null,
    customFields: task.customFields ?? {},
    projectKey: project.key,
    key: `${project.key}-${task.number}`,
  };
}
export function memberView(
  member: { userId: string; addedBy: string; addedAt: string },
  role: 'manager' | 'member',
) {
  return {
    userId: member.userId,
    role,
    addedBy: member.addedBy,
    addedAt: member.addedAt,
  };
}
