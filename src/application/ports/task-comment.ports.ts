import type { TaskComment } from '../../domain/task-comment/task-comment';
import type { Project } from '../../domain/project/project';
import type { Task } from '../../domain/task/task';
export interface CommentCursor {
  createdAt: string;
  id: string;
  taskId: string;
}
export abstract class TaskCommentRepository {
  abstract find(taskId: string, id: string): Promise<TaskComment | null>;
  abstract list(
    taskId: string,
    limit: number,
    cursor?: CommentCursor,
  ): Promise<TaskComment[]>;
  abstract authors(taskId: string): Promise<string[]>;
  abstract create(comment: TaskComment): Promise<void>;
  abstract save(comment: TaskComment, version: number): Promise<boolean>;
  abstract guardContext(task: Task, managerProject?: Project): Promise<boolean>;
}
export interface TaskCommentFact {
  taskId: string;
  projectId: string;
  taskTitle: string;
  projectName: string;
  commentId: string;
  authorId: string;
}
export abstract class TaskCommentPublisher {
  abstract added(
    data: TaskCommentFact & { excerpt: string; recipientIds: string[] },
  ): Promise<void>;
  abstract edited(data: TaskCommentFact): Promise<void>;
  abstract deleted(
    data: TaskCommentFact & { deletedBy: string },
  ): Promise<void>;
}
