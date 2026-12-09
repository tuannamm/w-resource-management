/**
 * One-off operator CLI: rebuilds `project_list_view` and `task_list_view` from
 * `projects`, `tasks`, `users`, and `approval_requests`.
 *   npm run rebuild:list-views
 * Idempotent. Loads only MongoDB/Config modules (no TCP, RabbitMQ, or health server).
 */
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  DatabaseModule,
  getDatabaseConnectionToken,
  type DatabaseConnection,
} from '@lib-infrastructure/database';
import { ListViewsRebuilder } from './infrastructure/persistence/mongoose/list-views/list-views.rebuilder';

const DEFAULT_REBUILD_ENV = {
  MONGODB_URI:
    'mongodb://admin:admin123@localhost:27017/project-management?authSource=admin&replicaSet=rs0&directConnection=true',
  USERS_COLLECTION: 'users',
  USERS_ID_FIELD: 'keycloakUserId',
  APPROVAL_COLLECTION: 'approval_requests',
} as const;

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: (env: Record<string, unknown>) => ({
        ...DEFAULT_REBUILD_ENV,
        ...env,
      }),
    }),
    DatabaseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        uri:
          config.get<string>('MONGODB_URI')?.trim() ||
          DEFAULT_REBUILD_ENV.MONGODB_URI,
      }),
    }),
  ],
  providers: [
    {
      provide: ListViewsRebuilder,
      inject: [getDatabaseConnectionToken(), ConfigService],
      useFactory: (
        connection: DatabaseConnection,
        config: ConfigService,
      ) =>
        new ListViewsRebuilder(connection, {
          usersCollection:
            config.get<string>('USERS_COLLECTION')?.trim() || 'users',
          usersIdField:
            config.get<string>('USERS_ID_FIELD')?.trim() || 'keycloakUserId',
          approvalCollection:
            config.get<string>('APPROVAL_COLLECTION')?.trim() ||
            'approval_requests',
        }),
    },
  ],
})
class RebuildListViewsCliModule {}

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(
    RebuildListViewsCliModule,
    {
      abortOnError: false,
      logger: ['error', 'warn'],
    },
  );
  try {
    await app.init();
    const result = await app.get(ListViewsRebuilder).rebuildAll();
    console.log(
      `Rebuilt project_list_view (${result.projectsRebuilt}) and task_list_view (${result.tasksRebuilt}).`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    `rebuild:list-views failed: ${error instanceof Error ? error.message : 'unknown error'}`,
  );
  process.exitCode = 1;
});
