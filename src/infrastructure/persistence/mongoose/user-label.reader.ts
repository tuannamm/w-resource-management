import type { Connection } from 'mongoose';
import {
  UserLabelReaderPort,
  type UserLabelSnapshot,
} from '../../../application/time-tracking/ports';

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseProfileVersion(value: unknown): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  return 0;
}

export class MongoUserLabelReader extends UserLabelReaderPort {
  constructor(
    private readonly connection: Connection,
    private readonly usersCollection: string,
    private readonly usersIdField: string,
  ) {
    super();
  }

  async readLabelSnapshot(userId: string): Promise<UserLabelSnapshot> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('Database connection is not ready');
    }
    const doc = await db.collection(this.usersCollection).findOne(
      { [this.usersIdField]: userId },
      { projection: { displayName: 1, username: 1, profileVersion: 1 } },
    );
    if (!doc) return { label: null, profileVersion: 0 };
    const label =
      readNonEmptyString(doc.displayName) ??
      readNonEmptyString(doc.username) ??
      null;
    return {
      label,
      profileVersion: parseProfileVersion(doc.profileVersion),
    };
  }

  async readLabel(userId: string): Promise<string | null> {
    return (await this.readLabelSnapshot(userId)).label;
  }
}
