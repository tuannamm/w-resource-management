import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { ConfigModule, ConfigService } from '@nestjs/config';
import {
  DatabaseModule,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import {
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
} from './application/time-tracking/ports';
import { TIME_TRACKING_HANDLERS } from './presentation/tcp/time-tracking/handlers';
import { MongooseProjectFactsAdapter } from './infrastructure/persistence/mongoose/time-tracking/mongoose-project-facts.adapter';
import { MongooseTimeTrackingRepository } from './infrastructure/persistence/mongoose/time-tracking/mongoose-time-tracking.repository';
import { SystemClock } from './infrastructure/persistence/mongoose/time-tracking/system-clock';
import { TimeTrackingController } from './presentation/tcp/time-tracking/time-tracking.controller';
@Module({
  imports: [CqrsModule, ConfigModule, DatabaseModule],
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
      inject: [getDatabaseConnectionToken()],
      useFactory: async (connection: DatabaseConnection) => {
        const repository = new MongooseTimeTrackingRepository(connection);
        await repository.ensureIndexes();
        return repository;
      },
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
})
export class TimeTrackingModule {}
