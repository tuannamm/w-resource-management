import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
  UserLabelReaderPort,
} from './application/time-tracking/ports';
import { TIME_TRACKING_HANDLERS } from './presentation/tcp/time-tracking/handlers';
import { MongooseProjectFactsAdapter } from './infrastructure/persistence/mongoose/time-tracking/mongoose-project-facts.adapter';
import { MongooseTimeTrackingRepository } from './infrastructure/persistence/mongoose/time-tracking/mongoose-time-tracking.repository';
import { SystemClock } from './infrastructure/persistence/mongoose/time-tracking/system-clock';
import { MongoUserLabelReader } from './infrastructure/persistence/mongoose/user-label.reader';
import { TimeTrackingController } from './presentation/tcp/time-tracking/time-tracking.controller';
@Module({
  imports: [ConfigModule, DatabaseModule],
  controllers: [TimeTrackingController],
  providers: [
    { provide: IdGenerator, useValue: { next: randomUUID } },
    ...TIME_TRACKING_HANDLERS,
    {
      provide: ProjectFactsPort,
      inject: [getDatabaseConnectionToken()],
      useFactory: (connection: DatabaseConnection) =>
        new MongooseProjectFactsAdapter(connection),
    },
    {
      provide: TimeTrackingRepository,
      inject: [getDatabaseConnectionToken(), UnitOfWork],
      useFactory: async (connection: DatabaseConnection, uow: UnitOfWork) => {
        const repository = new MongooseTimeTrackingRepository(connection, uow);
        await repository.ensureIndexes();
        return repository;
      },
    },
    {
      provide: UserLabelReaderPort,
      inject: [getDatabaseConnectionToken(), ConfigService],
      useFactory: (connection: DatabaseConnection, config: ConfigService) =>
        new MongoUserLabelReader(
          connection,
          config.get<string>('USERS_COLLECTION')?.trim() || 'users',
          config.get<string>('USERS_ID_FIELD')?.trim() || 'keycloakUserId',
        ),
    },
    {
      provide: Clock,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new SystemClock(
          config.get<string>('APP_TIMEZONE') ?? 'Asia/Ho_Chi_Minh',
        ),
    },
  ],
  exports: [TimeTrackingRepository, Clock, UserLabelReaderPort],
})
export class TimeTrackingModule {}
