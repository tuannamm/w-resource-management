import type { UnitOfWork } from '@lib-infrastructure/database';
import type { Connection, Model } from 'mongoose';
import type { TypeRepository } from '../../../application/ports/type.ports';
import {
  ProjectType,
  TaskType,
  type CatalogType,
  type TypeKind,
} from '../../../domain/type/type';
import { TypeMapper } from './persistence-mapper';
import { persistenceModel } from './persistence-model';
import {
  ProjectTypePersistenceEntity,
  TaskTypePersistenceEntity,
} from './type-persistence.entity';

const KINDS = {
  project: { entity: ProjectTypePersistenceEntity, aggregate: ProjectType },
  task: { entity: TaskTypePersistenceEntity, aggregate: TaskType },
} as const;

export class MongoTypeRepository implements TypeRepository {
  private readonly model: Model<any>;
  private readonly toDomain: (document: object) => CatalogType;
  constructor(
    kind: TypeKind,
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    const { entity, aggregate } = KINDS[kind];
    this.model = persistenceModel(connection, entity);
    this.toDomain = (document) => TypeMapper.toDomain(document, aggregate);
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
  async create(type: CatalogType): Promise<void> {
    await this.model.create([TypeMapper.toPersistence(type)], {
      session: this.session(),
    });
  }
  async save(type: CatalogType, expectedVersion: number): Promise<boolean> {
    const { _id, code: _code, ...fields } = TypeMapper.toPersistence(type);
    const result = await this.model
      .updateOne(
        { _id, version: expectedVersion },
        { $set: fields },
        { session: this.session() ?? undefined },
      )
      .exec();
    return result.modifiedCount === 1;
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
