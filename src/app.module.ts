import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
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
import type { AuthorizationCheckerPort } from './application/ports/authorization.ports';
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
  BudgetRepository,
  Clock as TimeTrackingClock,
  TimeTrackingRepository,
  UserLabelReaderPort,
} from './application/time-tracking/ports';
import {
  AUTHORIZATION_CHECKER,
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
import { DiscoveredAuthorizationChecker } from './infrastructure/authorization.client';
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
import { ResetProjectTimesheetModelMigration } from './infrastructure/persistence/mongoose/migrations/reset-project-timesheet-model.migration';
import { ResetLegacyPendingApprovalsMigration } from './infrastructure/persistence/mongoose/migrations/reset-legacy-pending-approvals.migration';
import { MongoProjectRepository } from './infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from './infrastructure/persistence/mongoose/task.repository';
import { MongooseBudgetRepository } from './infrastructure/persistence/mongoose/time-tracking/mongoose-budget.repository';
import { MongooseTimeTrackingRepository } from './infrastructure/persistence/mongoose/time-tracking/mongoose-time-tracking.repository';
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
  readonly authorizationChecker?: AuthorizationCheckerPort;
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

@Injectable()
export class ResourceStartupBootstrap implements OnModuleInit {
  constructor(
    private readonly resetProjectTimesheetModel: ResetProjectTimesheetModelMigration,
    private readonly resetLegacyPendingApprovals: ResetLegacyPendingApprovalsMigration,
    private readonly rebuildListViews: RebuildListViewsMigration,
    @Inject(PROJECT_REPOSITORY)
    private readonly projects: MongoProjectRepository,
    @Inject(TASK_REPOSITORY)
    private readonly tasks: MongoTaskRepository,
    @Inject(PROJECT_LIST_VIEW_READER)
    private readonly projectViews: MongoProjectListViewRepository,
    @Inject(TASK_LIST_VIEW_READER)
    private readonly taskViews: MongoTaskListViewRepository,
    private readonly timeTracking: MongooseTimeTrackingRepository,
    private readonly budget: MongooseBudgetRepository,
  ) {}

  async onModuleInit(): Promise<void> {
    // 1. Wipe legacy model and drop obsolete legacy indexes BEFORE building new unique indexes.
    await this.resetProjectTimesheetModel.run();
    // 2. Build current schema indexes on all collections.
    await Promise.all([
      this.projects.ensureIndexes(),
      this.tasks.ensureIndexes(),
      this.projectViews.ensureIndexes(),
      this.taskViews.ensureIndexes(),
      this.timeTracking.ensureIndexes(),
      this.budget.ensureIndexes(),
    ]);
    // 3. Reset any remaining pre-O3 submitted/in-review records & rebuild list views.
    await this.resetLegacyPendingApprovals.run();
    await this.rebuildListViews.run();
  }
}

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
          provide: AUTHORIZATION_CHECKER,
          inject: [ConfigService],
          useFactory: (config: ConfigService) =>
            options.authorizationChecker ??
            new DiscoveredAuthorizationChecker(config),
        },
        {
          provide: ListProjectActivitiesHandler,
          inject: [PROJECT_REPOSITORY, DiscoveredActivityLogClient],
          useFactory: (projects, client) =>
            new ListProjectActivitiesHandler(projects, client),
        },
        {
          provide: PROJECT_REPOSITORY,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: (
            connection: DatabaseConnection,
            uow: UnitOfWork,
          ) => new MongoProjectRepository(connection, uow),
        },
        {
          provide: TASK_REPOSITORY,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: (
            connection: DatabaseConnection,
            uow: UnitOfWork,
          ) => new MongoTaskRepository(connection, uow),
        },
        {
          provide: PROJECT_LIST_VIEW_READER,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: (
            connection: DatabaseConnection,
            uow: UnitOfWork,
          ) => new MongoProjectListViewRepository(connection, uow),
        },
        {
          provide: TASK_LIST_VIEW_READER,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: (
            connection: DatabaseConnection,
            uow: UnitOfWork,
          ) => new MongoTaskListViewRepository(connection, uow),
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
            BudgetRepository,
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
            budget: BudgetRepository,
          ) => {
            const logger = new Logger(ApplyApprovalDecisionHandler.name);
            return new ApplyApprovalDecisionHandler(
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
              budget,
              { warn: (message) => logger.warn(message) },
            );
          },
        },
        {
          provide: ResetProjectTimesheetModelMigration,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: (connection: DatabaseConnection, uow: UnitOfWork) =>
            new ResetProjectTimesheetModelMigration(connection, uow),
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
            ResetProjectTimesheetModelMigration,
          ],
          useFactory: (
            connection: DatabaseConnection,
            rebuilder: ListViewsRebuilder,
            legacyMigration: ResetLegacyPendingApprovalsMigration,
            wipeMigration: ResetProjectTimesheetModelMigration,
          ) =>
            new RebuildListViewsMigration(
              connection,
              rebuilder,
              undefined,
              {
                // The wipe goes first so the rebuild never sees old-model rows.
                run: async () => {
                  await wipeMigration.run();
                  return legacyMigration.run();
                },
              },
            ),
        },
        ResourceStartupBootstrap,
        ...ResourceCqrsHandlers,
      ],
    };
  }
}
