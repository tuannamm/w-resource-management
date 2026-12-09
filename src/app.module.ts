import { randomUUID } from 'node:crypto';
import { Module, type DynamicModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { CqrsModule, EventBus } from '@nestjs/cqrs';
import { HealthModule } from '@lib-infrastructure/core';
import {
  DatabaseModule,
  UnitOfWork,
  createDatabaseIndicator,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import {
  CommandPublishModule,
  EventConsumeModule,
  EventPublishModule,
  type EventRelayOptions,
} from '@lib-infrastructure/events';
import { RabbitMQModule, RabbitMQService } from '@lib-infrastructure/rabbitmq';
import { ServiceDiscoveryModule } from '@org/service-discovery-client';
import { ApplyApprovalDecisionHandler } from './application/commands/apply-approval-decision.handler';
import type {
  ListViewProjector,
  TaskListViewReader,
} from './application/ports/list-views.ports';
import type {
  Clock as ResourceClock,
  ProjectRepository,
  TaskRepository,
} from './application/ports/resource.ports';
import {
  Clock as TimeTrackingClock,
  TimeTrackingRepository,
  UserLabelReaderPort,
} from './application/time-tracking/ports';
import {
  LIST_VIEW_PROJECTOR,
  PROJECT_LIST_VIEW_READER,
  PROJECT_REPOSITORY,
  RESOURCE_CLOCK,
  RESOURCE_IDS,
  TASK_LIST_VIEW_READER,
  TASK_REPOSITORY,
} from './bootstrap/tokens';
import {
  CreateApprovalRequestCommand,
  ReassignApproversCommand,
} from './infrastructure/commands';
import { DiscoveredActivityLogClient } from './infrastructure/activity-log.client';
import {
  RESOURCE_INTEGRATION_EVENTS,
  TaskCompletedEvent,
} from './infrastructure/events';
import {
  MongoProjectListViewRepository,
  MongoTaskListViewRepository,
} from './infrastructure/persistence/mongoose/list-views/list-view.repositories';
import { ListViewsRebuilder } from './infrastructure/persistence/mongoose/list-views/list-views.rebuilder';
import { MongoListViewProjector } from './infrastructure/persistence/mongoose/list-views/mongo-list-view.projector';
import { RebuildListViewsMigration } from './infrastructure/persistence/mongoose/migrations/rebuild-list-views.migration';
import { ResetLegacyPendingApprovalsMigration } from './infrastructure/persistence/mongoose/migrations/reset-legacy-pending-approvals.migration';
import { MongoProjectRepository } from './infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from './infrastructure/persistence/mongoose/task.repository';
import { ListProjectActivitiesHandler } from './presentation/cqrs/project-activities';
import { ResourceCqrsHandlers } from './presentation/cqrs/resource.handlers';
import { ApprovalEventsController } from './presentation/events/approval-events.controller';
import { UserEventsController } from './presentation/events/user-events.controller';
import { ResourceGatewayRpcModule } from './presentation/tcp/gateway-rpc.module';
import { MemberController } from './presentation/tcp/member.controller';
import { ProjectController } from './presentation/tcp/project.controller';
import { ResourceController } from './presentation/tcp/resource.controller';
import { TaskController } from './presentation/tcp/task.controller';
import { TimeTrackingModule } from './time-tracking.module';

export interface AppModuleOptions {
  readonly env?: Record<string, string | undefined>;
  readonly relay?: EventRelayOptions;
}

const DEFAULT_ENV = {
  PORT: '4004',
  RESOURCE_HOST: '127.0.0.1',
  HEALTH_PORT: '9004',
  REGISTRY_URL: 'http://localhost:8500',
  MONGODB_URI:
    'mongodb://admin:admin123@localhost:27017/project-management?authSource=admin&replicaSet=rs0&directConnection=true',
  RABBITMQ_URI: 'amqp://guest:guest@localhost:5672',
  RABBITMQ_QUEUE: 'w-resource-management',
  RABBITMQ_EXCHANGE: 'pm.events',
  USERS_COLLECTION: 'users',
  USERS_ID_FIELD: 'keycloakUserId',
  APPROVAL_COLLECTION: 'approval_requests',
} as const;

@Module({})
export class AppModule {
  static forRoot(options: AppModuleOptions = {}): DynamicModule {
    const resolvedEnv = { ...process.env, ...options.env };
    const exchange =
      resolvedEnv.RABBITMQ_EXCHANGE?.trim() || DEFAULT_ENV.RABBITMQ_EXCHANGE;
    const rabbitMQ = RabbitMQModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        queue:
          config.get<string>('RABBITMQ_QUEUE')?.trim() ||
          DEFAULT_ENV.RABBITMQ_QUEUE,
        exchange:
          config.get<string>('RABBITMQ_EXCHANGE')?.trim() ||
          DEFAULT_ENV.RABBITMQ_EXCHANGE,
      }),
    });

    return {
      module: AppModule,
      imports: [
        CqrsModule.forRoot(),
        ResourceGatewayRpcModule,
        ConfigModule.forRoot({
          isGlobal: true,
          cache: true,
          validate: (env: Record<string, unknown>) => ({
            ...DEFAULT_ENV,
            ...env,
            ...options.env,
          }),
        }),
        DatabaseModule,
        rabbitMQ,
        EventPublishModule.forRoot({
          exchange,
          ...(options.relay !== undefined ? { relay: options.relay } : {}),
        }),
        EventPublishModule.forFeature(RESOURCE_INTEGRATION_EVENTS),
        CommandPublishModule.forFeature([
          CreateApprovalRequestCommand,
          ReassignApproversCommand,
        ]),
        EventConsumeModule.forRoot(),
        TimeTrackingModule,
        ServiceDiscoveryModule.forRoot(),
        HealthModule.forRootAsync({
          imports: [DatabaseModule, rabbitMQ],
          inject: [getDatabaseConnectionToken(), RabbitMQService],
          useFactory: (
            connection: DatabaseConnection,
            rabbit: RabbitMQService,
          ) => ({
            indicators: [
              createDatabaseIndicator(connection),
              {
                name: 'rabbitmq',
                probes: ['ready'],
                check: async () => ({ status: rabbit.isReady ? 'up' : 'down' }),
              },
            ],
          }),
        }),
      ],
      controllers: [
        ResourceController,
        ProjectController,
        TaskController,
        MemberController,
        ApprovalEventsController,
        UserEventsController,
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
          useFactory: async (
            connection: DatabaseConnection,
            uow: UnitOfWork,
          ) => {
            const repository = new MongoProjectRepository(connection, uow);
            await repository.ensureIndexes();
            return repository;
          },
        },
        {
          provide: TASK_REPOSITORY,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: async (
            connection: DatabaseConnection,
            uow: UnitOfWork,
          ) => {
            const repository = new MongoTaskRepository(connection, uow);
            await repository.ensureIndexes();
            return repository;
          },
        },
        {
          provide: PROJECT_LIST_VIEW_READER,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: async (
            connection: DatabaseConnection,
            uow: UnitOfWork,
          ) => {
            const repository = new MongoProjectListViewRepository(
              connection,
              uow,
            );
            await repository.ensureIndexes();
            return repository;
          },
        },
        {
          provide: TASK_LIST_VIEW_READER,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: async (
            connection: DatabaseConnection,
            uow: UnitOfWork,
          ) => {
            const repository = new MongoTaskListViewRepository(connection, uow);
            await repository.ensureIndexes();
            return repository;
          },
        },
        {
          provide: LIST_VIEW_PROJECTOR,
          inject: [getDatabaseConnectionToken(), UnitOfWork, UserLabelReaderPort],
          useFactory: (
            connection: DatabaseConnection,
            uow: UnitOfWork,
            userLabels: UserLabelReaderPort,
          ) => new MongoListViewProjector(connection, uow, userLabels),
        },
        {
          provide: RESOURCE_CLOCK,
          useValue: { now: () => new Date().toISOString() },
        },
        { provide: RESOURCE_IDS, useValue: { next: () => randomUUID() } },
        {
          provide: ApplyApprovalDecisionHandler,
          inject: [
            PROJECT_REPOSITORY,
            TASK_REPOSITORY,
            RESOURCE_CLOCK,
            EventBus,
            TimeTrackingRepository,
            TimeTrackingClock,
            LIST_VIEW_PROJECTOR,
            TASK_LIST_VIEW_READER,
          ],
          useFactory: (
            projects: ProjectRepository,
            tasks: TaskRepository,
            resourceClock: ResourceClock,
            eventBus: EventBus,
            timeTracking: TimeTrackingRepository,
            timeTrackingClock: TimeTrackingClock,
            listViews: ListViewProjector,
            taskViews: TaskListViewReader,
          ) =>
            new ApplyApprovalDecisionHandler(
              projects,
              tasks,
              resourceClock,
              {
                publish: (data) =>
                  eventBus.publish(new TaskCompletedEvent(data)),
              },
              timeTracking,
              timeTrackingClock,
              listViews,
              taskViews,
            ),
        },
        {
          provide: ResetLegacyPendingApprovalsMigration,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: (connection: DatabaseConnection, uow: UnitOfWork) =>
            new ResetLegacyPendingApprovalsMigration(connection, uow),
        },
        {
          provide: ListViewsRebuilder,
          inject: [getDatabaseConnectionToken(), ConfigService],
          useFactory: (
            connection: DatabaseConnection,
            config: ConfigService,
          ) =>
            new ListViewsRebuilder(connection, {
              usersCollection:
                config.get<string>('USERS_COLLECTION')?.trim() ||
                DEFAULT_ENV.USERS_COLLECTION,
              usersIdField:
                config.get<string>('USERS_ID_FIELD')?.trim() ||
                DEFAULT_ENV.USERS_ID_FIELD,
              approvalCollection:
                config.get<string>('APPROVAL_COLLECTION')?.trim() ||
                DEFAULT_ENV.APPROVAL_COLLECTION,
            }),
        },
        {
          provide: RebuildListViewsMigration,
          inject: [
            getDatabaseConnectionToken(),
            ListViewsRebuilder,
            ResetLegacyPendingApprovalsMigration,
          ],
          useFactory: (
            connection: DatabaseConnection,
            rebuilder: ListViewsRebuilder,
            legacyMigration: ResetLegacyPendingApprovalsMigration,
          ) =>
            new RebuildListViewsMigration(
              connection,
              rebuilder,
              undefined,
              legacyMigration,
            ),
        },
        ...ResourceCqrsHandlers,
      ],
    };
  }
}
