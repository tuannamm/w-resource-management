import type { UnitOfWork } from '@lib-infrastructure/database';
import type { Connection, Model } from 'mongoose';
import type { TypeRepository } from '../../../application/ports/type.ports';
import {
  ProjectType,
  TaskType,
  type CatalogType,
  type TypeKind,
} from '../../../domain/type/type';
import type { SchemaSnapshot } from '../../../domain/type/custom-fields';
import { TypeMapper } from './persistence-mapper';
import { persistenceModel } from './persistence-model';
import {
  ProjectTypePersistenceEntity,
  TaskTypePersistenceEntity,
  TaskTypeSchemaPersistenceEntity,
} from './type-persistence.entity';

const KINDS = {
  project: { entity: ProjectTypePersistenceEntity, aggregate: ProjectType },
  task: { entity: TaskTypePersistenceEntity, aggregate: TaskType },
} as const;

export class MongoTypeRepository implements TypeRepository {
  private readonly model: Model<any>;
  private readonly toDomain: (document: object) => CatalogType;
  /** Only task types keep schema versions. */
  private readonly schemas: Model<any> | null;
  constructor(
    kind: TypeKind,
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    const { entity, aggregate } = KINDS[kind];
    this.model = persistenceModel(connection, entity);
    this.toDomain = (document) => TypeMapper.toDomain(document, aggregate);
    this.schemas =
      kind === 'task'
        ? persistenceModel(connection, TaskTypeSchemaPersistenceEntity)
        : null;
  }
  // See MongoProjectRepository.ensureIndexes; the unique code is a business rule.
  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }
  private session() {
    return this.uow?.currentSession() ?? null;
  }
  async find(id: string): Promise<CatalogType | null> {
    const document = await this.model
      .findOne({ _id: id })
      .session(this.session())
      .lean()
      .exec();
    return document ? this.toDomain(document) : null;
  }
  // The catalog is a handful of admin-made rows, so it is never paged.
  async list(): Promise<CatalogType[]> {
    const documents = await this.model
      .find()
      .session(this.session())
      .lean()
      .exec();
    return documents.map(this.toDomain);
  }
  async findSchema(
    typeId: string,
    version: number,
  ): Promise<SchemaSnapshot | null> {
    if (!this.schemas) return null;
    const stored = await this.schemas
      .findOne({ _id: `${typeId}:${version}` })
      .session(this.session())
      .lean()
      .exec();
    if (stored) return { typeId, version, fields: stored.fields };
    // A type made before fields has no stored copy of its first version.
    const current = await this.find(typeId);
    const schema = current?.currentSchema();
    return schema?.version === version ? schema : null;
  }
  async create(type: CatalogType): Promise<void> {
    await this.model.create([TypeMapper.toPersistence(type)], {
      session: this.session(),
    });
    await this.storeSchema(type.currentSchema());
  }
  async save(type: CatalogType, expectedVersion: number): Promise<boolean> {
    const { _id, code: _code, ...fields } = TypeMapper.toPersistence(type);
    const schema = type.currentSchema();
    // Read first: the version being replaced may never have been copied out.
    const before = schema ? await this.find(_id) : null;
    const result = await this.model
      .updateOne(
        { _id, version: expectedVersion },
        { $set: fields },
        { session: this.session() ?? undefined },
      )
      .exec();
    if (result.modifiedCount !== 1) return false;
    const previous = before?.currentSchema();
    if (schema && previous && previous.version !== schema.version) {
      await this.storeSchema(previous);
      await this.storeSchema(schema);
    }
    return true;
  }
  private async storeSchema(schema: SchemaSnapshot | null): Promise<void> {
    if (!schema || !this.schemas) return;
    const { typeId, version, fields } = schema;
    await this.schemas
      .updateOne(
        { _id: `${typeId}:${version}` },
        { $setOnInsert: { typeId, version, fields, createdAt: new Date() } },
        { upsert: true, session: this.session() ?? undefined },
      )
      .exec();
  }
  // shortcut: every new reference to one type serializes on this document and
  // relies on transaction retries; stripe the counter if creates start to fail.
  async lockActive(id: string): Promise<boolean> {
    const result = await this.model
      .updateOne(
        { _id: id, active: true },
        { $inc: { usageSeq: 1 } },
        { session: this.session() ?? undefined },
      )
      .exec();
    return result.matchedCount === 1;
  }
}
