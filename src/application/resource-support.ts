import { DomainError } from '../domain/errors/domain-error';
import type { Project } from '../domain/project/project';
import type { Actor } from '../domain/project/project-access';
import {
  canEditTask,
  canManageProject,
  canSeeProject,
} from '../domain/project/project-access';
import type { Task } from '../domain/task/task';
import {
  SENIOR_MANAGER_PERMISSION,
  type AuthorizationCheckerPort,
} from './ports/authorization.ports';
import type {
  Clock,
  ProjectRepository,
  TaskRepository,
} from './ports/resource.ports';
export const fail = (
  code: string,
  message: string,
  details?: Record<string, unknown>,
): never => {
  throw new DomainError(code, message, details);
};
export const requireUnusedOrLive = <T extends { deletedAt: string | null }>(
  resource: T,
): T => {
  if (resource.deletedAt)
    fail('IDEMPOTENCY_KEY_USED', 'Idempotency key already used');
  return resource;
};
export const isDuplicate = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 11000;
export const canReadAll = (actor: Actor) =>
  actor.permissions.has('projects:read-all') ||
  actor.permissions.has('projects:manage-all');
export function checkDates(startDate?: string, endDate?: string) {
  if (startDate && endDate && endDate < startDate)
    fail('VALIDATION_ERROR', 'End date must not precede start date', {
      fields: ['endDate'],
    });
}

export async function loadProject(
  projects: ProjectRepository,
  id: string,
  actor: Actor,
) {
  const project = await projects.find(id);
  if (!project || !canSeeProject(actor, project))
    return fail('PROJECT_NOT_FOUND', 'Project not found');
  return project;
}

export async function loadTask(
  projects: ProjectRepository,
  tasks: TaskRepository,
  id: string,
  actor: Actor,
) {
  const task = await tasks.find(id);
  if (!task) return fail('TASK_NOT_FOUND', 'Task not found');
  const project = await projects.find(task.projectId);
  if (!project || !canSeeProject(actor, project))
    return fail('TASK_NOT_FOUND', 'Task not found');
  return { task, project };
}

export function requireManager(actor: Actor, project: Project) {
  if (!canManageProject(actor, project))
    fail('FORBIDDEN', 'Project management required');
}

export async function requireNotSeniorManager(
  authz: AuthorizationCheckerPort,
  userId: string,
): Promise<void> {
  if (await authz.hasPermission(userId, SENIOR_MANAGER_PERMISSION)) {
    fail(
      'SENIOR_MANAGER_NOT_ALLOWED',
      'Senior managers cannot become project members or managers',
    );
  }
}

export function requireTaskEditor(actor: Actor, project: Project, task: Task) {
  if (!canEditTask(actor, project, task))
    fail('FORBIDDEN', 'Task access denied');
}

export function checkVersion(current: number, requested?: number) {
  if (requested !== undefined && requested !== current)
    fail('CONCURRENT_UPDATE', 'Resource was modified');
}

export async function saveProject(
  projects: ProjectRepository,
  clock: Clock,
  project: Project,
  requested?: number,
) {
  checkVersion(project.version, requested);
  const previous = project.version;
  project.version++;
  project.updatedAt = clock.now();
  if (!(await projects.save(project, previous)))
    fail('CONCURRENT_UPDATE', 'Resource was modified');
}

export async function saveTask(
  tasks: TaskRepository,
  clock: Clock,
  task: Task,
  requested?: number,
) {
  checkVersion(task.version, requested);
  const previous = task.version;
  task.version++;
  task.updatedAt = clock.now();
  if (!(await tasks.save(task, previous)))
    fail('CONCURRENT_UPDATE', 'Resource was modified');
}
