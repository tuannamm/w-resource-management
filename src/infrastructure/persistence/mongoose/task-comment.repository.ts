import type { UnitOfWork } from '@lib-infrastructure/database';
import type { Connection, Model } from 'mongoose';
import { TaskComment } from '../../../domain/task-comment/task-comment';
import type { Project } from '../../../domain/project/project';
import type { Task } from '../../../domain/task/task';
import {
  TaskCommentRepository,
  type CommentCursor,
} from '../../../application/ports/task-comment.ports';
import { TaskCommentPersistenceEntity } from './task-comment-persistence.entity';
import { persistenceModel } from './persistence-model';
export class TaskCommentMapper {
  static toDomain(doc: TaskCommentPersistenceEntity): TaskComment {
    return TaskComment.restore({
      id: doc._id,
      taskId: doc.taskId,
      authorId: doc.authorId,
      body: doc.deleted ? null : doc.body,
      createdAt: doc.createdAt.toISOString(),
      editedAt: doc.editedAt?.toISOString() ?? null,
      deleted: doc.deleted,
      version: doc.version,
    });
  }
  static toPersistence(comment: TaskComment): TaskCommentPersistenceEntity {
    const { id, createdAt, editedAt, ...state } = comment.snapshot();
    return {
      ...state,
      _id: id,
      createdAt: new Date(createdAt),
      editedAt: editedAt ? new Date(editedAt) : null,
    };
  }
}
export class MongoTaskCommentRepository extends TaskCommentRepository {
  private readonly model: Model<any>;
  constructor(
    private readonly connection: Connection,
    private readonly uow: Pick<UnitOfWork, 'currentSession'>,
  ) {
    super();
    this.model = persistenceModel(connection, TaskCommentPersistenceEntity);
  }
  async find(taskId: string, id: string): Promise<TaskComment | null> {
    const doc = await this.model
      .findOne({ _id: id, taskId })
      .session(this.uow.currentSession() ?? null)
      .lean()
      .exec();
    return doc ? TaskCommentMapper.toDomain(doc) : null;
  }
  async list(
    taskId: string,
    limit: number,
    cursor?: CommentCursor,
  ): Promise<TaskComment[]> {
    const after = cursor
      ? {
          $or: [
            { createdAt: { $gt: new Date(cursor.createdAt) } },
            { createdAt: new Date(cursor.createdAt), _id: { $gt: cursor.id } },
          ],
        }
      : {};
    const docs = await this.model
      .find({ taskId, ...after })
      .sort({ createdAt: 1, _id: 1 })
      .limit(limit)
      .session(this.uow.currentSession() ?? null)
      .lean()
      .exec();
    return docs.map(TaskCommentMapper.toDomain);
  }
  async authors(taskId: string): Promise<string[]> {
    return this.model
      .distinct('authorId', { taskId })
      .session(this.uow.currentSession() ?? null)
      .exec();
  }
  async create(comment: TaskComment): Promise<void> {
    await this.model.create([TaskCommentMapper.toPersistence(comment)], {
      session: this.uow.currentSession(),
    });
  }
  async save(comment: TaskComment, version: number): Promise<boolean> {
    const state = TaskCommentMapper.toPersistence(comment);
    const result = await this.model
      .replaceOne(
        { _id: state._id, taskId: state.taskId, version, deleted: false },
        state,
        { session: this.uow.currentSession() },
      )
      .exec();
    return result.modifiedCount === 1;
  }
  async guardContext(task: Task, managerProject?: Project): Promise<boolean> {
    const session = this.uow.currentSession();
    if (!session) throw new Error('Comment writes require a transaction');
    // Membership uses the transaction snapshot; concurrent removal may still allow one comment to commit.
    if (managerProject) {
      const projectLock = await this.connection
        .collection('projects')
        .updateOne(
          {
            _id: managerProject.id as never,
            version: managerProject.version,
            managerId: managerProject.managerId,
            deletedAt: null,
          },
          { $inc: { managerLockSeq: 1 } },
          { session },
        );
      if (projectLock.matchedCount !== 1) return false;
    }
    const taskLock = await this.connection
      .collection('tasks')
      .updateOne(
        { _id: task.id as never, version: task.version, deletedAt: null },
        { $inc: { commentLockSeq: 1 } },
        { session },
      );
    return taskLock.matchedCount === 1;
  }
}
