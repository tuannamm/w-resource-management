import type { Connection } from 'mongoose';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { ResourceCommandReceipts, type ResourceCommandReceipt } from '../../../application/ports/resource-command-receipts.port';
import { ResourceCommandReceiptPersistenceEntity } from './resource-command-receipt-persistence.entity';
import { persistenceModel } from './persistence-model';

export class MongoResourceCommandReceipts extends ResourceCommandReceipts {
  private readonly model;
  constructor(connection: Connection, private readonly uow: UnitOfWork) {
    super();
    this.model = persistenceModel(connection, ResourceCommandReceiptPersistenceEntity);
  }
  async find(operationKey: string): Promise<ResourceCommandReceipt | null> {
    const row = await this.model.findById(operationKey).session(this.uow.currentSession() ?? null).lean().exec();
    return row ? { operationKey: row.operationKey, command: row.command, resultPayload: row.resultPayload, createdAt: row.createdAt.toISOString() } : null;
  }
  async create(receipt: ResourceCommandReceipt) {
    try {
      await this.model.create([{ ...receipt, _id: receipt.operationKey, createdAt: new Date(receipt.createdAt) }], { session: this.uow.currentSession() });
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      // A competing attempt committed first; retry to replay its receipt.
      throw Object.assign(new Error('Concurrent resource operation receipt'), { errorLabels: ['TransientTransactionError'] });
    }
  }
}
