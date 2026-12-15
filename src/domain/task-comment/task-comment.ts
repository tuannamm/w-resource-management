import { DomainError } from '../errors/domain-error';
import type { Actor, ProjectAccess } from '../project/project-access';
import { canManageProject } from '../project/project-access';

export interface TaskCommentState {
  id: string;
  taskId: string;
  authorId: string;
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  version: number;
}

export class TaskComment {
  private constructor(private state: TaskCommentState) {}
  static restore(state: TaskCommentState): TaskComment {
    return new TaskComment({ ...state });
  }
  static create(
    id: string,
    taskId: string,
    authorId: string,
    body: string,
    now: string,
  ): TaskComment {
    return new TaskComment({
      id,
      taskId,
      authorId,
      body: this.validateBody(body),
      createdAt: now,
      editedAt: null,
      deleted: false,
      version: 1,
    });
  }
  static validateBody(body: string): string {
    if (
      typeof body !== 'string' ||
      !body.trim() ||
      Array.from(body.trim()).length > 5000
    )
      throw new DomainError(
        'VALIDATION_ERROR',
        'Comment body must contain 1 to 5,000 characters',
      );
    return body.trim();
  }
  snapshot(): TaskCommentState {
    return { ...this.state };
  }
  canEdit(actor: Actor): boolean {
    return !this.state.deleted && actor.userId === this.state.authorId;
  }
  canDelete(actor: Actor, project: ProjectAccess): boolean {
    return (
      !this.state.deleted &&
      (actor.userId === this.state.authorId || canManageProject(actor, project))
    );
  }
  private checkVersion(version: number): void {
    if (version !== this.state.version)
      throw new DomainError('CONCURRENT_UPDATE', 'Resource was modified');
  }
  edit(actor: Actor, body: string, version: number, now: string): void {
    this.checkVersion(version);
    if (!this.canEdit(actor))
      throw new DomainError(
        'FORBIDDEN',
        'Only the author can edit a live comment',
      );
    this.state.body = TaskComment.validateBody(body);
    this.state.editedAt = now;
    this.state.version++;
  }
  delete(actor: Actor, project: ProjectAccess, version: number): void {
    this.checkVersion(version);
    if (!this.canDelete(actor, project))
      throw new DomainError('FORBIDDEN', 'Comment deletion is not allowed');
    this.state.body = null;
    this.state.deleted = true;
    this.state.version++;
  }
}
