import { Entity, Field, MongoDBRepository } from '@lib-infrastructure/database';

const indexes = [
  { fields: { code: 1 as const }, options: { unique: true } },
];

export class TypeFields {
  @Field({ type: String })
  _id!: string;

  @Field({ type: String, required: true })
  code!: string;

  @Field({ type: String, required: true })
  name!: string;

  @Field({ type: String, default: null })
  description!: string;

  @Field({ type: String, required: true })
  color!: string;

  @Field({ type: String, required: true })
  icon!: string;

  @Field({ type: Boolean, required: true })
  active!: boolean;

  /** Moved by every new reference; see TypeRepository.lockActive. */
  @Field({ type: Number })
  usageSeq!: number;

  @Field({ type: Date, required: true })
  createdAt!: Date;

  @Field({ type: Date })
  updatedAt!: Date;

  @Field({ type: Number })
  version!: number;
}

@Entity({ collection: 'project_types', versionKey: false, indexes })
export class ProjectTypePersistenceEntity extends TypeFields {}

@Entity({ collection: 'task_types', versionKey: false, indexes })
export class TaskTypePersistenceEntity extends TypeFields {}

export class ProjectTypePersistenceRepository extends MongoDBRepository<ProjectTypePersistenceEntity> {
  readonly entity = ProjectTypePersistenceEntity;
}
export class TaskTypePersistenceRepository extends MongoDBRepository<TaskTypePersistenceEntity> {
  readonly entity = TaskTypePersistenceEntity;
}
