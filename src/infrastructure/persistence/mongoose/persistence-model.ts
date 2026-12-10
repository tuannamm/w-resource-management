import { getEntityDefinition } from '@lib-infrastructure/database';
import type { Connection, Model } from 'mongoose';

/** Reuse the registered schema for standalone adapters and integration fixtures. */
export function persistenceModel(
  connection: Connection,
  entity: new () => object,
): Model<any> {
  const { collection, schema } = getEntityDefinition(entity);
  return (
    connection.models[collection] ??
    connection.model(collection, schema, collection)
  );
}
