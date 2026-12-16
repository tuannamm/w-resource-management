import { DomainError } from '../../../domain/errors/domain-error';
import type { Project } from '../../../domain/project/project';
import type { Connection } from 'mongoose';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { ResourceCommandReader } from '../../../application/ports/resource-command-reader.port';
import { ProjectMapper, TaskMapper } from './persistence-mapper';

export class MongoResourceCommandReader extends ResourceCommandReader {
  constructor(
    private readonly connection: Connection,
    private readonly uow: UnitOfWork,
    private readonly usersCollection: string,
    private readonly usersIdField: string,
  ) {
    super();
  }

  async requireActiveUser(userId: string) {
    // A write lock makes a concurrent status change retry this transaction.
    const result = await this.connection
      .db!.collection(this.usersCollection)
      .updateOne(
        { [this.usersIdField]: userId, status: 'active' },
        { $inc: { resourceAssignmentLockSeq: 1 } },
        { session: this.uow.currentSession() },
      );
    if (!result.matchedCount)
      throw new DomainError(
        'MANAGER_INACTIVE',
        'Project manager must be an active user',
      );
  }

  async lockManager(project: Project) {
    const result = await this.connection.db!.collection('projects').updateOne(
      {
        _id: project.id as never,
        managerId: project.managerId,
        version: project.version,
        deletedAt: null,
      },
      { $inc: { managerLockSeq: 1 } },
      { session: this.uow.currentSession() },
    );
    if (!result.matchedCount) {
      const error = new Error(
        'Project manager changed while reassigning tasks',
      );
      Object.assign(error, { errorLabels: ['TransientTransactionError'] });
      throw error;
    }
  }

  async openTasks(userId: string) {
    const docs = await this.connection
      .db!.collection('tasks')
      .find(
        { assigneeId: userId, status: { $ne: 'done' }, deletedAt: null },
        { session: this.uow.currentSession() },
      )
      .toArray();
    return docs.map(TaskMapper.toDomain);
  }

  async managedProjects(userId: string) {
    const session = this.uow.currentSession();
    const docs = await this.connection
      .db!.collection('projects')
      .find({ managerId: userId, deletedAt: null }, { session })
      .toArray();
    const projects = docs.map(ProjectMapper.toDomain);
    const ids = [
      ...new Set(projects.flatMap((p) => p.members.map((m) => m.userId))),
    ];
    const users = await this.connection
      .db!.collection(this.usersCollection)
      .find({ [this.usersIdField]: { $in: ids } }, { session })
      .toArray();
    const byId = new Map(users.map((user) => [user[this.usersIdField], user]));
    return {
      items: projects.map((project) => ({
        projectId: project.id,
        key: project.key,
        name: project.name,
        members: project.members.map(({ userId }) => {
          const user = byId.get(userId);
          return {
            userId,
            name: user?.displayName || user?.username || userId,
            active: user?.status === 'active',
          };
        }),
      })),
    };
  }
}
