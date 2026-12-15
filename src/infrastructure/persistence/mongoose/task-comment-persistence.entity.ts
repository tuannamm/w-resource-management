import { taskCommentIndexes } from './task-comment.indexes';
import {
  Entity,
  Field,
  MongoDBRepository,
  getEntityDefinition,
} from '@lib-infrastructure/database';
@Entity({ collection: 'task_comments', versionKey: false })
export class TaskCommentPersistenceEntity {
  @Field({ type: String }) _id!: string;
  @Field({ type: String, required: true }) taskId!: string;
  @Field({ type: String, required: true }) authorId!: string;
  @Field({ type: String, default: null }) body!: string | null;
  @Field({ type: Date, required: true }) createdAt!: Date;
  @Field({ type: Date, default: null }) editedAt!: Date | null;
  @Field({ type: Boolean, required: true }) deleted!: boolean;
  @Field({ type: Number, required: true }) version!: number;
}
export class TaskCommentPersistenceRepository extends MongoDBRepository<TaskCommentPersistenceEntity> {
  readonly entity = TaskCommentPersistenceEntity;
}

for (const index of taskCommentIndexes) {
  getEntityDefinition(TaskCommentPersistenceEntity).schema.index(index.keys, {
    name: index.name,
  });
}
