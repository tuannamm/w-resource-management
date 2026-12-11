import { randomUUID } from 'node:crypto';
import type { Connection } from 'mongoose';

export const PROJECT_TYPE_ID = randomUUID();
export const TASK_TYPE_ID = randomUUID();

/** One active type per catalog, for suites that boot the real service. */
export async function seedTypes(connection: Connection): Promise<void> {
  const now = new Date();
  for (const [collection, id, code] of [
    ['project_types', PROJECT_TYPE_ID, 'INTERNAL'],
    ['task_types', TASK_TYPE_ID, 'FEATURE'],
  ])
    await connection.db!.collection<{ _id: string }>(collection).insertOne({
      _id: id,
      code,
      name: code,
      description: null,
      color: 'brand',
      icon: 'folder',
      active: true,
      createdAt: now,
      updatedAt: now,
      version: 1,
    } as { _id: string });
}
