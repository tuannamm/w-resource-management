import type { Connection } from 'mongoose';
import { ProjectFactsPort } from '../../../../application/time-tracking/ports';
interface ProjectRow {
  _id: string;
  name: string;
  status: 'active' | 'submitted' | 'completed' | 'archived';
  budgetMinutes?: number | null;
  managerId: string;
  members: { userId: string }[];
  deletedAt: Date | null;
}
interface TaskRow {
  _id: string;
  projectId: string;
  deletedAt: Date | null;
}
// This adapter deliberately exposes no project/task write operation.
export class MongooseProjectFactsAdapter extends ProjectFactsPort {
  constructor(private readonly connection: Connection) {
    super();
  }
  async project(id: string) {
    const row = await this.connection
      .db!.collection<ProjectRow>('projects')
      .findOne({ _id: id, deletedAt: null });
    return row
      ? {
          id: row._id,
          name: row.name,
          status: row.status,
          ...(typeof row.budgetMinutes === 'number'
            ? { budgetMinutes: row.budgetMinutes }
            : {}),
          managerId: row.managerId,
          members: row.members.map(({ userId }) => ({ userId })),
        }
      : null;
  }
  async taskBelongsTo(taskId: string, projectId: string) {
    return (
      (await this.connection
        .db!.collection<TaskRow>('tasks')
        .countDocuments(
          { _id: taskId, projectId, deletedAt: null },
          { limit: 1 },
        )) > 0
    );
  }
}
