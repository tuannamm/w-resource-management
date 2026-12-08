import type { Connection } from 'mongoose';
import { UserLabelReaderPort } from '../../../application/time-tracking/ports';

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export class MongoUserLabelReader extends UserLabelReaderPort {
  constructor(
    private readonly connection: Connection,
    private readonly usersCollection: string,
    private readonly usersIdField: string,
  ) {
    super();
  }

  async readLabel(userId: string): Promise<string | null> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }
    const doc = await db.collection(this.usersCollection).findOne(
      { [this.usersIdField]: userId },
      { projection: { displayName: 1, username: 1 } },
    );
    if (!doc) return null;
    return (
      readNonEmptyString(doc.displayName) ??
      readNonEmptyString(doc.username) ??
      null
    );
  }
}
