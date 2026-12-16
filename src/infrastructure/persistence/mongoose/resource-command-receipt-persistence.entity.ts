import { Entity, Field, MongoDBRepository, getEntityDefinition } from '@lib-infrastructure/database';
import { resourceCommandReceiptIndexes } from './resource-command-receipt.indexes';

@Entity({ collection: 'resource_command_receipts', versionKey: false })
export class ResourceCommandReceiptPersistenceEntity {
  @Field({ type: String }) _id!: string;
  @Field({ type: String, required: true }) operationKey!: string;
  @Field({ type: String, required: true }) command!: string;
  @Field({ type: Object, required: true }) resultPayload!: Record<string, unknown>;
  @Field({ type: Date, required: true }) createdAt!: Date;
}

export class ResourceCommandReceiptPersistenceRepository extends MongoDBRepository<ResourceCommandReceiptPersistenceEntity> {
  readonly entity = ResourceCommandReceiptPersistenceEntity;
}

for (const index of resourceCommandReceiptIndexes) {
  getEntityDefinition(ResourceCommandReceiptPersistenceEntity).schema.index(
    index.keys,
    { ...index.options },
  );
}
