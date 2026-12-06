import { ListProjectActivitiesHandler } from './presentation/cqrs/project-activities';
import { DiscoveredActivityLogClient } from './infrastructure/activity-log.client';
import { HealthModule } from '@lib-infrastructure/core';
import { ServiceDiscoveryModule } from '@org/service-discovery-client';
import {
  DatabaseModule,
  UnitOfWork,
  createDatabaseIndicator,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import { EventPublishModule } from '@lib-infrastructure/events';
import { TaskCompletedEvent } from './infrastructure/events/task-completed.event';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';
import { randomUUID } from 'node:crypto';
import {
  PROJECT_REPOSITORY,
  RESOURCE_CLOCK,
  RESOURCE_IDS,
  TASK_REPOSITORY,
} from './bootstrap/tokens';
import { MongoProjectRepository } from './infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from './infrastructure/persistence/mongoose/task.repository';
import { ResourceCqrsHandlers } from './presentation/cqrs/resource.handlers';
import { MemberController } from './presentation/tcp/member.controller';
import { ProjectController } from './presentation/tcp/project.controller';
import { ResourceController } from './presentation/tcp/resource.controller';
import { TaskController } from './presentation/tcp/task.controller';

import { ResourceGatewayRpcModule } from './presentation/tcp/gateway-rpc.module';
import { TimeTrackingModule } from './time-tracking.module';

@Module({
  imports: [
    CqrsModule.forRoot(),
    ResourceGatewayRpcModule,
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: (env: Record<string, unknown>) => ({
        PORT: '4004',
        RESOURCE_HOST: '127.0.0.1',
        HEALTH_PORT: '9004',
        REGISTRY_URL: 'http://localhost:8500',
        MONGODB_URI:
          'mongodb://admin:admin123@localhost:27017/project-management?authSource=admin&replicaSet=rs0&directConnection=true',
        ...env,
      }),
    }),
    DatabaseModule,
    EventPublishModule.forRoot(),
    EventPublishModule.forFeature([TaskCompletedEvent]),
    TimeTrackingModule,
    ServiceDiscoveryModule.forRoot(),
    HealthModule.forRootAsync({
      imports: [DatabaseModule],
      inject: [getDatabaseConnectionToken()],
      useFactory: (connection: DatabaseConnection) => ({
        indicators: [createDatabaseIndicator(connection)],
      }),
    }),
  ],
  controllers: [
    ResourceController,
    ProjectController,
    TaskController,
    MemberController,
  ],
  providers: [
    DiscoveredActivityLogClient,
    {
      provide: ListProjectActivitiesHandler,
      inject: [PROJECT_REPOSITORY, DiscoveredActivityLogClient],
      useFactory: (projects, client) =>
        new ListProjectActivitiesHandler(projects, client),
    },
    {
      provide: PROJECT_REPOSITORY,
      inject: [getDatabaseConnectionToken(), UnitOfWork],
      useFactory: async (connection: DatabaseConnection, uow: UnitOfWork) => {
        const repository = new MongoProjectRepository(connection, uow);
        await repository.ensureIndexes();
        return repository;
      },
    },
    {
      provide: TASK_REPOSITORY,
      inject: [getDatabaseConnectionToken(), UnitOfWork],
      useFactory: async (connection: DatabaseConnection, uow: UnitOfWork) => {
        const repository = new MongoTaskRepository(connection, uow);
        await repository.ensureIndexes();
        return repository;
      },
    },
    {
      provide: RESOURCE_CLOCK,
      useValue: { now: () => new Date().toISOString() },
    },
    { provide: RESOURCE_IDS, useValue: { next: () => randomUUID() } },
    ...ResourceCqrsHandlers,
  ],
})
export class AppModule {}
