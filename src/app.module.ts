import { ResourceCommandReceipts } from './application/ports/resource-command-receipts.port';
import { MongoResourceCommandReceipts } from './infrastructure/persistence/mongoose/resource-command-receipts.repository';
import { ResourceCommandReceiptPersistenceRepository } from './infrastructure/persistence/mongoose/resource-command-receipt-persistence.entity';
import { ResourceCommandsController } from './presentation/commands/resource-commands.controller';
import { ReassignUserTasksHandler } from './application/commands/reassign-user-tasks.handler';
import { ResourceCommandReader } from './application/ports/resource-command-reader.port';
import { MongoResourceCommandReader } from './infrastructure/persistence/mongoose/resource-command.reader';
import { TaskCommentPersistenceRepository } from './infrastructure/persistence/mongoose/task-comment-persistence.entity';
import { MongoTaskCommentRepository } from './infrastructure/persistence/mongoose/task-comment.repository';
import { TaskCommentHandler } from './application/comments/task-comment.handler';
import { TaskCommentController } from './presentation/tcp/task-comment.controller';
import {
  TaskCommentAddedEvent,
  TaskCommentEditedEvent,
  TaskCommentDeletedEvent,
} from './infrastructure/events/task-comment.events';
import { ProjectPersistenceRepository } from './infrastructure/persistence/mongoose/project-persistence.entity';
import {
  TaskPersistenceRepository,
  TaskCounterPersistenceRepository,
} from './infrastructure/persistence/mongoose/task-persistence.entity';
import { TaskDueReminderPersistenceRepository } from './infrastructure/persistence/mongoose/task-due-reminder-persistence.entity';
import {
  TimeEntryPersistenceRepository,
  TimesheetPersistenceRepository,
} from './infrastructure/persistence/mongoose/time-tracking/time-tracking-persistence.entity';
import { BudgetReservationPersistenceRepository } from './infrastructure/persistence/mongoose/time-tracking/budget-reservation-persistence.entity';
import {
  ProjectListViewPersistenceRepository,
  TaskListViewPersistenceRepository,
} from './infrastructure/persistence/mongoose/list-views/list-view-persistence.entity';
import { randomUUID } from 'node:crypto';
import {
  Logger,
  Module,
  type DynamicModule,
  type Provider,
} from '@nestjs/common';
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
  COMMAND_INBOX_STORE,
  FILE_STORAGE,
  LIST_VIEW_PROJECTOR,
  PROJECT_LIST_VIEW_READER,
  PROJECT_REPOSITORY,
  PROJECT_TYPE_CATALOG,
  PROJECT_TYPE_REPOSITORY,
  RESOURCE_CLOCK,
  RESOURCE_IDS,
  TASK_LIST_VIEW_READER,
  TASK_REPOSITORY,
  TASK_TYPE_CATALOG,
  TASK_TYPE_REPOSITORY,
} from './bootstrap/tokens';
import {
  CreateApprovalRequestCommand,
  UpdateParticipantsCommand,
} from './infrastructure/commands';
import {
  publishingProjects,
  publishingTasks,
  publishingTypes,
} from './application/facts/publishing-repositories';
import type { TypeRepository } from './application/ports/type.ports';
import { TypeCatalogHandler } from './application/types/type-catalog.handler';
import {
  ProjectType,
  TaskType,
  type CatalogType,
  type TypeKind,
  type TypeState,
} from './domain/type/type';
import {
  ProjectTypePersistenceRepository,
  TaskTypePersistenceRepository,
} from './infrastructure/persistence/mongoose/type-persistence.entity';
import { MongoTypeRepository } from './infrastructure/persistence/mongoose/type.repository';
import { TypeController } from './presentation/tcp/type.controller';
import { TypeEventsController } from './presentation/events/type-events.controller';
import { OutboxResourceFacts } from './infrastructure/events/outbox-resource-facts';
import { DashboardSnapshotHandler } from './application/dashboard/snapshot';
import { MongoDashboardSnapshotReader } from './infrastructure/persistence/mongoose/dashboard-snapshot.reader';
import { DashboardController } from './presentation/tcp/dashboard.controller';
import { DiscoveredActivityLogClient } from './infrastructure/activity-log.client';
import { DiscoveredAuthorizationChecker } from './infrastructure/authorization.client';
import { DiscoveredFileStorageClient } from './infrastructure/file-storage.client';
import type { FileStoragePort } from './application/ports/file-storage.ports';
import { TaskAttachmentHandler } from './application/attachments/task-attachment.handler';
import {
  RESOURCE_INTEGRATION_EVENTS,
  TaskCompletedEvent,
  TaskAssignedEvent,
  taskDueSoonEvent,
} from './infrastructure/events';
import {
  MongoProjectListViewRepository,
  MongoTaskListViewRepository,
} from './infrastructure/persistence/mongoose/list-views/list-view.repositories';
import { MongoListViewProjector } from './infrastructure/persistence/mongoose/list-views/mongo-list-view.projector';
import { MongoProjectRepository } from './infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from './infrastructure/persistence/mongoose/task.repository';
import {
  MongoCommandInboxStore,
  MongoDueSoonTaskReader,
  MongoTaskDueReminderStore,
} from './infrastructure/persistence/mongoose/task-due-reminder.repository';
import { ScanDueSoonTasksHandler } from './application/commands/scan-due-soon-tasks.handler';
import { TaskCommandsController } from './presentation/commands/task-commands.controller';
import { ListProjectActivitiesHandler } from './presentation/cqrs/project-activities';
import { ResourceCqrsHandlers } from './presentation/cqrs/resource.handlers';
import { ApprovalEventsController } from './presentation/events/approval-events.controller';
import { UserEventsController } from './presentation/events/user-events.controller';
import { ResourceGatewayRpcModule } from './presentation/tcp/gateway-rpc.module';
import { MemberController } from './presentation/tcp/member.controller';
import { ProjectController } from './presentation/tcp/project.controller';
import { ResourceController } from './presentation/tcp/resource.controller';
import { TaskController } from './presentation/tcp/task.controller';
import { TaskAttachmentController } from './presentation/tcp/task-attachment.controller';
import { TimeTrackingModule } from './time-tracking.module';
import {
  ProjectReviewRepository,
  ProjectReviewPublisher,
} from './application/ports/project-review.ports';
import {
  ProjectReviewEntryHandler,
  ProjectSubmissionHandler,
} from './application/project-review/project-review.handlers';
import { ProjectSettlementHandler } from './application/project-review/project-settlement.handler';
import { MongoProjectReviewRepository } from './infrastructure/persistence/mongoose/project-review.repository';
import { ProjectReviewController } from './presentation/tcp/project-review.controller';
import {
  ProjectSubmittedEvent,
  ProjectReviewApprovedEvent,
  projectRejectedEvent,
  ProjectReviewEntryChangedEvent,
} from './infrastructure/events/project-review.events';
import { CommandBus as OutboxCommandBus } from '@lib-infrastructure/events';
import {
  ProjectFactsPort,
  IdGenerator,
} from './application/time-tracking/ports';
import { ReservationCleanupJob } from './infrastructure/jobs/reservation-cleanup.job';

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
} as const;

function typeCatalogProviders(
  kind: TypeKind,
  repositoryToken: symbol,
  catalogToken: symbol,
  make: (state: TypeState) => CatalogType,
): Provider[] {
  return [
    {
      provide: repositoryToken,
      inject: [getDatabaseConnectionToken(), UnitOfWork, EventBus],
      useFactory: async (
        connection: DatabaseConnection,
        uow: UnitOfWork,
        events: EventBus,
      ) => {
        const repository = new MongoTypeRepository(kind, connection, uow);
        return publishingTypes(
          repository,
          kind,
          new OutboxResourceFacts(events, connection, uow),
        );
      },
    },
    {
      provide: catalogToken,
      inject: [repositoryToken, RESOURCE_CLOCK, RESOURCE_IDS, UnitOfWork],
      useFactory: (
        types: TypeRepository,
        clock: ResourceClock,
        ids: { next(): string },
        uow: UnitOfWork,
      ) => new TypeCatalogHandler(types, make, clock, ids, uow),
    },
  ];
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
        DatabaseModule.forFeature([
          { repository: ResourceCommandReceiptPersistenceRepository, collection: 'resource_command_receipts' },
          { repository: ProjectPersistenceRepository, collection: 'projects' },
          { repository: TaskPersistenceRepository, collection: 'tasks' },
          {
            repository: TaskCommentPersistenceRepository,
            collection: 'task_comments',
          },
          {
            repository: TaskCounterPersistenceRepository,
            collection: 'task_counters',
          },
          {
            repository: TaskDueReminderPersistenceRepository,
            collection: 'task_due_reminders',
          },
          {
            repository: TimeEntryPersistenceRepository,
            collection: 'time_entries',
          },
          {
            repository: TimesheetPersistenceRepository,
            collection: 'timesheets',
          },
          {
            repository: BudgetReservationPersistenceRepository,
            collection: 'budget_reservations',
          },
          {
            repository: ProjectListViewPersistenceRepository,
            collection: 'project_list_view',
          },
          {
            repository: TaskListViewPersistenceRepository,
            collection: 'task_list_view',
          },
          {
            repository: ProjectTypePersistenceRepository,
            collection: 'project_types',
          },
          {
            repository: TaskTypePersistenceRepository,
            collection: 'task_types',
          },
        ]),
        rabbitMQ,
        EventPublishModule.forRoot({
          exchange,
          ...(options.relay !== undefined ? { relay: options.relay } : {}),
        }),
        EventPublishModule.forFeature(RESOURCE_INTEGRATION_EVENTS),
        CommandPublishModule.forFeature([
          CreateApprovalRequestCommand,
          UpdateParticipantsCommand,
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
        ProjectReviewController,
        ResourceController,
        ProjectController,
        TaskController,
        TaskAttachmentController,
        TaskCommentController,
        TypeController,
        MemberController,
        DashboardController,
        ApprovalEventsController,
        UserEventsController,
        TypeEventsController,
        TaskCommandsController,
        ResourceCommandsController,
      ],
      providers: [
        {
          provide: ResourceCommandReceipts,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: (connection, uow) => new MongoResourceCommandReceipts(connection, uow),
        },
        {
          provide: ResourceCommandReader,
          inject: [getDatabaseConnectionToken(), UnitOfWork, ConfigService],
          useFactory: (connection, uow, config: ConfigService) =>
            new MongoResourceCommandReader(
              connection,
              uow,
              config.get('USERS_COLLECTION')!,
              config.get('USERS_ID_FIELD')!,
            ),
        },
        {
          provide: ReassignUserTasksHandler,
          inject: [
            ResourceCommandReader,
            PROJECT_REPOSITORY,
            TASK_REPOSITORY,
            RESOURCE_CLOCK,
            LIST_VIEW_PROJECTOR,
            EventBus,
            UnitOfWork,
          ],
          useFactory: (
            reader,
            projects,
            tasks,
            clock,
            views,
            events: EventBus,
            uow,
          ) =>
            new ReassignUserTasksHandler(
              reader,
              projects,
              tasks,
              clock,
              views,
              {
                publish: async (data) => {
                  await events.publish(new TaskAssignedEvent(data));
                },
              },
              uow,
            ),
        },
        {
          provide: TaskCommentHandler,
          inject: [
            PROJECT_REPOSITORY,
            TASK_REPOSITORY,
            getDatabaseConnectionToken(),
            UnitOfWork,
            EventBus,
            UserLabelReaderPort,
            RESOURCE_CLOCK,
            RESOURCE_IDS,
          ],
          useFactory: (
            projects,
            tasks,
            connection,
            uow,
            events,
            labels,
            clock,
            ids,
          ) =>
            new TaskCommentHandler(
              projects,
              tasks,
              new MongoTaskCommentRepository(connection, uow),
              labels,
              uow,
              {
                added: async (data) => {
                  await events.publish(new TaskCommentAddedEvent(data));
                },
                edited: async (data) => {
                  await events.publish(new TaskCommentEditedEvent(data));
                },
                deleted: async (data) => {
                  await events.publish(new TaskCommentDeletedEvent(data));
                },
              },
              clock,
              ids,
            ),
        },
        ...typeCatalogProviders(
          'project',
          PROJECT_TYPE_REPOSITORY,
          PROJECT_TYPE_CATALOG,
          (state) => new ProjectType(state),
        ),
        ...typeCatalogProviders(
          'task',
          TASK_TYPE_REPOSITORY,
          TASK_TYPE_CATALOG,
          (state) => new TaskType(state),
        ),
        {
          provide: ProjectReviewRepository,
          inject: [getDatabaseConnectionToken(), UnitOfWork],
          useFactory: (connection: DatabaseConnection, uow: UnitOfWork) =>
            new MongoProjectReviewRepository(connection, uow),
        },
        {
          provide: ProjectReviewPublisher,
          inject: [EventBus, OutboxCommandBus],
          useFactory: (
            events: EventBus,
            commands: OutboxCommandBus,
          ): ProjectReviewPublisher => ({
            submitted: async (data) => {
              await events.publish(new ProjectSubmittedEvent(data));
              commands.send(
                new CreateApprovalRequestCommand({
                  subject: {
                    type: 'project',
                    id: data.projectId,
                    label: data.projectName,
                  },
                  scope: {
                    type: 'project',
                    id: data.projectId,
                    label: data.projectName,
                  },
                  participants: {},
                }),
              );
            },
            approved: async (data) => {
              await events.publish(new ProjectReviewApprovedEvent(data));
            },
            rejected: async (data) => {
              await events.publish(projectRejectedEvent(data));
            },
            entryChanged: async (data) => {
              await events.publish(new ProjectReviewEntryChangedEvent(data));
            },
          }),
        },
        {
          provide: ProjectSubmissionHandler,
          inject: [
            PROJECT_REPOSITORY,
            ProjectReviewRepository,
            TimeTrackingClock,
            UnitOfWork,
            ProjectReviewPublisher,
            LIST_VIEW_PROJECTOR,
            BudgetRepository,
          ],
          useFactory: (projects, review, clock, uow, events, views, budget) =>
            new ProjectSubmissionHandler(
              projects,
              review,
              clock,
              uow,
              events,
              views,
              budget,
            ),
        },
        {
          provide: ProjectReviewEntryHandler,
          inject: [
            PROJECT_REPOSITORY,
            ProjectReviewRepository,
            TimeTrackingRepository,
            ProjectFactsPort,
            TimeTrackingClock,
            IdGenerator,
            UnitOfWork,
            ProjectReviewPublisher,
            BudgetRepository,
          ],
          useFactory: (
            projects,
            review,
            entries,
            facts,
            clock,
            ids,
            uow,
            events,
            budget,
          ) =>
            new ProjectReviewEntryHandler(
              projects,
              review,
              entries,
              facts,
              clock,
              ids,
              uow,
              events,
              budget,
            ),
        },
        {
          provide: ProjectSettlementHandler,
          inject: [
            PROJECT_REPOSITORY,
            ProjectReviewRepository,
            TimeTrackingRepository,
            BudgetRepository,
            TimeTrackingClock,
            UnitOfWork,
            ProjectReviewPublisher,
            LIST_VIEW_PROJECTOR,
            ConfigService,
            ReservationCleanupJob,
          ],
          useFactory: (
            projects,
            review,
            entries,
            budget,
            clock,
            uow,
            events,
            views,
            config: ConfigService,
            cleanup: ReservationCleanupJob,
          ) => {
            const logger = new Logger(ProjectSettlementHandler.name);
            const handler = new ProjectSettlementHandler(
              projects,
              review,
              entries,
              budget,
              clock,
              uow,
              events,
              views,
              Number(config.get('BUDGET_RESERVATION_TTL_MS')) || undefined,
              { warn: (message) => logger.warn(message) },
            );
            cleanup.setProjectReconciler((id, result) =>
              handler.reconcile(id, result),
            );
            return handler;
          },
        },
        DiscoveredActivityLogClient,
        {
          provide: FILE_STORAGE,
          useClass: DiscoveredFileStorageClient,
        },
        {
          provide: TaskAttachmentHandler,
          inject: [PROJECT_REPOSITORY, TASK_REPOSITORY, FILE_STORAGE],
          useFactory: (
            projects: ProjectRepository,
            tasks: TaskRepository,
            files: FileStoragePort,
          ) => new TaskAttachmentHandler(projects, tasks, files),
        },
        {
          provide: DashboardSnapshotHandler,
          inject: [
            getDatabaseConnectionToken(),
            TimeTrackingClock,
            ConfigService,
          ],
          useFactory: (
            connection: DatabaseConnection,
            clock: TimeTrackingClock,
            config: ConfigService,
          ) =>
            new DashboardSnapshotHandler(
              new MongoDashboardSnapshotReader(connection),
              clock,
              // Empty by default: no caller may read the snapshot.
              new Set(
                (config.get<string>('DASHBOARD_SNAPSHOT_CALLERS') ?? '')
                  .split(',')
                  .map((caller) => caller.trim())
                  .filter(Boolean),
              ),
            ),
        },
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
          inject: [getDatabaseConnectionToken(), UnitOfWork, EventBus],
          useFactory: async (
            connection: DatabaseConnection,
            uow: UnitOfWork,
            events: EventBus,
          ) => {
            const facts = new OutboxResourceFacts(events, connection, uow);
            const repository = new MongoProjectRepository(connection, uow);
            return publishingProjects(repository, facts);
          },
        },
        {
          provide: TASK_REPOSITORY,
          inject: [getDatabaseConnectionToken(), UnitOfWork, EventBus],
          useFactory: async (
            connection: DatabaseConnection,
            uow: UnitOfWork,
            events: EventBus,
          ) => {
            const facts = new OutboxResourceFacts(events, connection, uow);
            const repository = new MongoTaskRepository(connection, uow);
            return publishingTasks(repository, facts);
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
            return repository;
          },
        },
        {
          provide: LIST_VIEW_PROJECTOR,
          inject: [
            getDatabaseConnectionToken(),
            UnitOfWork,
            UserLabelReaderPort,
          ],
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
            ProjectSettlementHandler,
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
            projectSettlement: ProjectSettlementHandler,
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
              projectSettlement,
            );
          },
        },
        ...ResourceCqrsHandlers,
        {
          provide: COMMAND_INBOX_STORE,
          inject: [getDatabaseConnectionToken()],
          useFactory: (connection: DatabaseConnection) =>
            new MongoCommandInboxStore(connection),
        },
        {
          provide: ScanDueSoonTasksHandler,
          inject: [
            getDatabaseConnectionToken(),
            UnitOfWork,
            EventBus,
            RESOURCE_CLOCK,
            RESOURCE_IDS,
          ],
          useFactory: (
            connection: DatabaseConnection,
            uow: UnitOfWork,
            eventBus: EventBus,
            clock: ResourceClock,
            ids: { next(): string },
          ) =>
            new ScanDueSoonTasksHandler(
              new MongoDueSoonTaskReader(connection, uow),
              new MongoTaskDueReminderStore(connection, uow),
              {
                publish: (data) => eventBus.publish(taskDueSoonEvent(data)),
              },
              uow,
              clock,
              ids,
            ),
        },
      ],
    };
  }
}
