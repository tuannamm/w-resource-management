import { Entity, Field, MongoDBRepository } from '@lib-infrastructure/database';

@Entity({
  collection: 'task_due_reminders',
  versionKey: false,
})
export class TaskDueReminderPersistenceEntity {
  @Field({ type: String })
  _id!: string;

  @Field({ type: String, required: true })
  taskId!: string;

  @Field({ type: String, required: true })
  dueDate!: string;

  @Field({ type: Number, required: true })
  daysLeft!: number;

  @Field({ type: String, required: true })
  runId!: string;

  @Field({ type: Date, required: true })
  remindedAt!: Date;
}

export class TaskDueReminderPersistenceRepository extends MongoDBRepository<TaskDueReminderPersistenceEntity> {
  readonly entity = TaskDueReminderPersistenceEntity;
}
