import { TaskComment } from '../../domain/task-comment/task-comment';
import type { Actor } from '../../domain/project/project-access';
import type { Project } from '../../domain/project/project';
import type {
  Clock,
  IdGenerator,
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { TransactionRunner } from '../ports/task-completion.ports';
import type { UserLabelReaderPort } from '../time-tracking/ports';
import {
  TaskCommentPublisher,
  TaskCommentRepository,
  type CommentCursor,
} from '../ports/task-comment.ports';
import { fail, loadTask } from '../resource-support';

export function commentRecipients(
  authorId: string,
  assigneeId: string | null,
  creatorId: string,
  previousAuthors: string[],
): string[] {
  return [
    ...new Set(
      [assigneeId, creatorId, ...previousAuthors].filter(
        (id): id is string => !!id && id !== authorId,
      ),
    ),
  ];
}
function decodeCursor(
  cursor: string | undefined,
  taskId: string,
): CommentCursor | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      value.taskId !== taskId ||
      typeof value.id !== 'string' ||
      !/^[0-9a-f-]{36}$/i.test(value.id) ||
      typeof value.createdAt !== 'string' ||
      new Date(value.createdAt).toISOString() !== value.createdAt
    )
      throw new Error();
    return { taskId, id: value.id, createdAt: value.createdAt };
  } catch {
    return fail('VALIDATION_ERROR', 'Invalid comment cursor');
  }
}
export class TaskCommentHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly comments: TaskCommentRepository,
    private readonly labels: UserLabelReaderPort,
    private readonly uow: TransactionRunner,
    private readonly events: TaskCommentPublisher,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}
  private async view(comment: TaskComment, actor: Actor, project: Project) {
    const state = comment.snapshot();
    return {
      ...state,
      authorName:
        (await this.labels.readLabel(state.authorId)) ?? state.authorId,
      canEdit: comment.canEdit(actor),
      canDelete: comment.canDelete(actor, project),
    };
  }
  async list(actor: Actor, taskId: string, cursor?: string, limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      fail('VALIDATION_ERROR', 'Invalid comment limit');
    const { project } = await loadTask(
      this.projects,
      this.tasks,
      taskId,
      actor,
    );
    const rows = await this.comments.list(
      taskId,
      limit + 1,
      decodeCursor(cursor, taskId),
    );
    const hasNext = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page.at(-1)?.snapshot();
    return {
      items: await Promise.all(
        page.map((comment) => this.view(comment, actor, project)),
      ),
      pageInfo: {
        limit,
        hasNext,
        nextCursor:
          hasNext && last
            ? Buffer.from(
                JSON.stringify({
                  taskId,
                  createdAt: last.createdAt,
                  id: last.id,
                }),
              ).toString('base64url')
            : null,
      },
    };
  }
  async add(actor: Actor, taskId: string, body: string) {
    return this.uow.run(async () => {
      const { project, task } = await loadTask(
        this.projects,
        this.tasks,
        taskId,
        actor,
      );
      if (!(await this.comments.guardContext(task)))
        fail('CONCURRENT_UPDATE', 'Resource was modified');
      const recipientIds = commentRecipients(
        actor.userId,
        task.assigneeId,
        task.createdBy,
        await this.comments.authors(taskId),
      );
      const comment = TaskComment.create(
        this.ids.next(),
        taskId,
        actor.userId,
        body,
        this.clock.now(),
      );
      await this.comments.create(comment);
      await this.events.added({
        taskId,
        projectId: project.id,
        taskTitle: task.title,
        projectName: project.name,
        commentId: comment.snapshot().id,
        authorId: actor.userId,
        excerpt: Array.from(comment.snapshot().body!).slice(0, 200).join(''),
        recipientIds,
      });
      return this.view(comment, actor, project);
    });
  }
  async change(
    actor: Actor,
    taskId: string,
    commentId: string,
    version: number,
    body?: string,
  ) {
    return this.uow.run(async () => {
      const { project, task } = await loadTask(
        this.projects,
        this.tasks,
        taskId,
        actor,
      );
      const comment = await this.comments.find(taskId, commentId);
      if (!comment) return fail('COMMENT_NOT_FOUND', 'Comment not found');
      if (body === undefined) comment.delete(actor, project, version);
      else comment.edit(actor, body, version, this.clock.now());
      const managerProject =
        body === undefined &&
        actor.userId !== comment.snapshot().authorId &&
        !actor.permissions.has('projects:manage-all')
          ? project
          : undefined;
      if (
        !(await this.comments.guardContext(task, managerProject)) ||
        !(await this.comments.save(comment, version))
      )
        fail('CONCURRENT_UPDATE', 'Resource was modified');
      const fact = {
        taskId,
        projectId: project.id,
        taskTitle: task.title,
        projectName: project.name,
        commentId,
        authorId: comment.snapshot().authorId,
      };
      if (body === undefined)
        await this.events.deleted({ ...fact, deletedBy: actor.userId });
      else await this.events.edited(fact);
      return this.view(comment, actor, project);
    });
  }
}
