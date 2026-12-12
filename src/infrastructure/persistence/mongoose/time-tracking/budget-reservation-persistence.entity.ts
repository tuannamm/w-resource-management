import { Entity, Field, MongoDBRepository } from '@lib-infrastructure/database';
@Entity({
  collection: 'budget_reservations',
  versionKey: false,
})
export class BudgetReservationPersistenceEntity {
  @Field({ type: String })
  _id!: string;

  @Field({ type: String, required: true })
  projectId!: string;

  @Field({ type: String, required: true })
  timesheetId!: string;
  @Field({ type: String })
  subjectType!: string;
  @Field({ type: Number })
  reviewRound!: number;

  @Field({ type: Number, required: true })
  minutes!: number;

  @Field({ type: String, required: true })
  status!: string;

  @Field({ type: Date, required: true })
  createdAt!: Date;

  @Field({ type: Date, required: true })
  expiresAt!: Date;
}

export class BudgetReservationPersistenceRepository extends MongoDBRepository<BudgetReservationPersistenceEntity> {
  readonly entity = BudgetReservationPersistenceEntity;
}
