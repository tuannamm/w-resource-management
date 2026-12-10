import { randomUUID } from 'node:crypto';
import { Logger, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { EventBus } from '@nestjs/cqrs';
import {
  publishingBudget,
  publishingTimeTracking,
} from './application/facts/publishing-repositories';
import { OutboxResourceFacts } from './infrastructure/events/outbox-resource-facts';
import {
  DatabaseModule,
  UnitOfWork,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import {
  ApprovalRequestStatusPort,
  ApprovalRevisionPort,
  BudgetRepository,
  Clock,
  IdGenerator,
  ProjectFactsPort,
  TimeTrackingRepository,
  UserLabelReaderPort,
} from './application/time-tracking/ports';
import { DiscoveredApprovalStatusClient } from './infrastructure/approval-status.client';
import { ReleaseExpiredReservationsHandler } from './application/time-tracking/budget.handlers';
import { TIME_TRACKING_HANDLERS } from './presentation/tcp/time-tracking/handlers';
import { MongooseProjectFactsAdapter } from './infrastructure/persistence/mongoose/time-tracking/mongoose-project-facts.adapter';
import { MongooseTimeTrackingRepository } from './infrastructure/persistence/mongoose/time-tracking/mongoose-time-tracking.repository';
import { SystemClock } from './infrastructure/persistence/mongoose/time-tracking/system-clock';
import { MongoProjectRepository } from './infrastructure/persistence/mongoose/project.repository';
import { MongooseBudgetRepository } from './infrastructure/persistence/mongoose/time-tracking/mongoose-budget.repository';
import { ReservationCleanupJob } from './infrastructure/jobs/reservation-cleanup.job';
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
      inject: [getDatabaseConnectionToken(), UnitOfWork, EventBus],
      useFactory: async (
        connection: DatabaseConnection,
        uow: UnitOfWork,
        events: EventBus,
      ) => {
        const repository = new MongooseTimeTrackingRepository(connection, uow);
        await repository.ensureIndexes();
        return publishingTimeTracking(
          repository,
          new OutboxResourceFacts(events, connection, uow),
        );
      },
    },
    {
      provide: BudgetRepository,
      inject: [getDatabaseConnectionToken(), UnitOfWork, EventBus],
      useFactory: async (
        connection: DatabaseConnection,
        uow: UnitOfWork,
        events: EventBus,
      ) => {
        const repository = new MongooseBudgetRepository(connection, uow);
        await repository.ensureIndexes();
        return publishingBudget(
          repository,
          new OutboxResourceFacts(events, connection, uow),
        );
      },
    },
    DiscoveredApprovalStatusClient,
    {
      provide: ApprovalRequestStatusPort,
      useExisting: DiscoveredApprovalStatusClient,
    },
    {
      provide: ApprovalRevisionPort,
      inject: [getDatabaseConnectionToken(), UnitOfWork],
      useFactory: (connection: DatabaseConnection, uow: UnitOfWork) =>
        new MongoProjectRepository(connection, uow),
    },
    {
      provide: ReservationCleanupJob,
      inject: [
        TimeTrackingRepository,
        BudgetRepository,
        Clock,
        UnitOfWork,
        ApprovalRequestStatusPort,
        ConfigService,
      ],
      useFactory: (
        repository: TimeTrackingRepository,
        budget: BudgetRepository,
        clock: Clock,
        uow: UnitOfWork,
        approvalStatus: ApprovalRequestStatusPort,
        config: ConfigService,
      ) => {
        const logger = new Logger(ReleaseExpiredReservationsHandler.name);
        return new ReservationCleanupJob(
          new ReleaseExpiredReservationsHandler(
            repository,
            budget,
            clock,
            uow,
            approvalStatus,
            { warn: (message) => logger.warn(message) },
          ),
          Number(config.get('BUDGET_CLEANUP_INTERVAL_MS')) || 5 * 60 * 1000,
        );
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
  exports: [
    ProjectFactsPort,
    IdGenerator,
    ApprovalRequestStatusPort,
    ReservationCleanupJob,
    TimeTrackingRepository,
    BudgetRepository,
    Clock,
    UserLabelReaderPort,
  ],
})
export class TimeTrackingModule {}
