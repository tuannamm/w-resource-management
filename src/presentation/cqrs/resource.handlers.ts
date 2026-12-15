import { Inject, Optional } from '@nestjs/common';
import { CommandHandler, EventBus, QueryHandler } from '@nestjs/cqrs';
import { CommandBus } from '@lib-infrastructure/events';
import {
  CreateApprovalRequestCommand,
  UpdateParticipantsCommand,
} from '../../infrastructure/commands';
import { UnitOfWork } from '@lib-infrastructure/database';
import {
  ProjectManagerChangedEvent,
  ProjectMemberAddedEvent,
  TaskAssignedEvent,
  TaskReviewRequestedEvent,
} from '../../infrastructure/events';
import {
  AddProjectMemberHandler,
  RemoveProjectMemberHandler,
} from '../../application/commands/member-command.handlers';
import {
  AddProjectMemberCommand,
  RemoveProjectMemberCommand,
} from '../../application/commands/member.commands';
import {
  ArchiveProjectHandler,
  CreateProjectHandler,
  DeleteProjectHandler,
  RestoreProjectHandler,
  SetProjectManagerHandler,
  UpdateProjectHandler,
} from '../../application/commands/project-command.handlers';
import {
  ArchiveProjectCommand,
  CreateProjectCommand,
  DeleteProjectCommand,
  RestoreProjectCommand,
  SetProjectManagerCommand,
  UpdateProjectCommand,
} from '../../application/commands/project.commands';
import {
  AssignTaskHandler,
  ChangeTaskStatusHandler,
  CreateTaskHandler,
  DeleteTaskHandler,
  UpdateTaskHandler,
} from '../../application/commands/task-command.handlers';
import {
  AssignTaskCommand,
  ChangeTaskStatusCommand,
  CreateTaskCommand,
  DeleteTaskCommand,
  UpdateTaskCommand,
} from '../../application/commands/task.commands';
import {
  allowNonSeniorManagerChecker,
  type AuthorizationCheckerPort,
} from '../../application/ports/authorization.ports';
import type {
  ListViewProjector,
  ProjectListViewReader,
  TaskListViewReader,
} from '../../application/ports/list-views.ports';
import type {
  Clock,
  IdGenerator,
  ProjectRepository,
  TaskRepository,
} from '../../application/ports/resource.ports';
import { ListMembersHandler } from '../../application/queries/member-query.handlers';
import { ListMembersQuery } from '../../application/queries/member.queries';
import {
  GetProjectHandler,
  ListProjectsHandler,
} from '../../application/queries/project-query.handlers';
import {
  GetProjectQuery,
  ListProjectsQuery,
} from '../../application/queries/project.queries';
import {
  GetTaskCustomFieldsBatchHandler,
  GetTaskHandler,
  ListMyTasksHandler,
  ListTasksHandler,
} from '../../application/queries/task-query.handlers';
import {
  GetTaskCustomFieldsBatchQuery,
  GetTaskQuery,
  ListMyTasksQuery,
  ListTasksQuery,
} from '../../application/queries/task.queries';
import {
  AUTHORIZATION_CHECKER,
  LIST_VIEW_PROJECTOR,
  PROJECT_LIST_VIEW_READER,
  PROJECT_REPOSITORY,
  PROJECT_TYPE_REPOSITORY,
  RESOURCE_CLOCK,
  RESOURCE_IDS,
  TASK_LIST_VIEW_READER,
  TASK_REPOSITORY,
  TASK_TYPE_REPOSITORY,
} from '../../bootstrap/tokens';
import type { TypeRepository } from '../../application/ports/type.ports';
@QueryHandler(ListProjectsQuery)
export class NestListProjectsHandler extends ListProjectsHandler {
  constructor(
    @Inject(PROJECT_LIST_VIEW_READER) projectViews: ProjectListViewReader,
  ) {
    super(projectViews);
  }
}
@QueryHandler(GetProjectQuery)
export class NestGetProjectHandler extends GetProjectHandler {
  constructor(@Inject(PROJECT_REPOSITORY) projects: ProjectRepository) {
    super(projects);
  }
}
@CommandHandler(CreateProjectCommand)
export class NestCreateProjectHandler extends CreateProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    @Inject(RESOURCE_IDS) ids: IdGenerator,
    uow: UnitOfWork,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
    @Optional()
    @Inject(AUTHORIZATION_CHECKER)
    authz: AuthorizationCheckerPort = allowNonSeniorManagerChecker,
    @Inject(PROJECT_TYPE_REPOSITORY) types: TypeRepository,
  ) {
    super(projects, clock, ids, uow, listViews, authz, types);
  }
}
@CommandHandler(UpdateProjectCommand)
export class NestUpdateProjectHandler extends UpdateProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
    @Inject(PROJECT_TYPE_REPOSITORY) types: TypeRepository,
  ) {
    super(projects, clock, uow, listViews, types);
  }
}
@CommandHandler(ArchiveProjectCommand)
export class NestArchiveProjectHandler extends ArchiveProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
  ) {
    super(projects, clock, uow, listViews);
  }
}
@CommandHandler(RestoreProjectCommand)
export class NestRestoreProjectHandler extends RestoreProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
  ) {
    super(projects, clock, uow, listViews);
  }
}
@CommandHandler(DeleteProjectCommand)
export class NestDeleteProjectHandler extends DeleteProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
  ) {
    super(projects, clock, uow, listViews);
  }
}
@CommandHandler(SetProjectManagerCommand)
export class NestSetProjectManagerHandler extends SetProjectManagerHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    eventBus: EventBus,
    commandBus: CommandBus,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
    @Optional()
    @Inject(AUTHORIZATION_CHECKER)
    authz: AuthorizationCheckerPort = allowNonSeniorManagerChecker,
  ) {
    super(
      projects,
      clock,
      uow,
      {
        publish: async (data, scopeRevision) => {
          await eventBus.publish(new ProjectManagerChangedEvent(data));
          commandBus.send(
            new UpdateParticipantsCommand({
              scope: {
                type: 'project',
                id: data.projectId,
                label: data.projectName,
              },
              revision: scopeRevision,
              role: 'projectManager',
              userIds: [data.managerId],
            }),
          );
        },
      },
      listViews,
      authz,
    );
  }
}
@QueryHandler(ListMembersQuery)
export class NestListMembersHandler extends ListMembersHandler {
  constructor(@Inject(PROJECT_REPOSITORY) projects: ProjectRepository) {
    super(projects);
  }
}
@CommandHandler(AddProjectMemberCommand)
export class NestAddProjectMemberHandler extends AddProjectMemberHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    eventBus: EventBus,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
    @Optional()
    @Inject(AUTHORIZATION_CHECKER)
    authz: AuthorizationCheckerPort = allowNonSeniorManagerChecker,
  ) {
    super(
      projects,
      clock,
      uow,
      {
        publish: async (data) => {
          await eventBus.publish(new ProjectMemberAddedEvent(data));
        },
      },
      listViews,
      authz,
    );
  }
}
@CommandHandler(RemoveProjectMemberCommand)
export class NestRemoveProjectMemberHandler extends RemoveProjectMemberHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
  ) {
    super(projects, tasks, clock, uow, listViews);
  }
}
@QueryHandler(ListTasksQuery)
export class NestListTasksHandler extends ListTasksHandler {
  constructor(
    @Inject(PROJECT_LIST_VIEW_READER) projectViews: ProjectListViewReader,
    @Inject(TASK_LIST_VIEW_READER) taskViews: TaskListViewReader,
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
  ) {
    super(projectViews, taskViews, projects, tasks);
  }
}
@QueryHandler(ListMyTasksQuery)
export class NestListMyTasksHandler extends ListMyTasksHandler {
  constructor(
    @Inject(TASK_LIST_VIEW_READER) taskViews: TaskListViewReader,
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
  ) {
    super(taskViews, projects, tasks);
  }
}
@QueryHandler(GetTaskQuery)
export class NestGetTaskHandler extends GetTaskHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
  ) {
    super(projects, tasks);
  }
}
@QueryHandler(GetTaskCustomFieldsBatchQuery)
export class NestGetTaskCustomFieldsBatchHandler extends GetTaskCustomFieldsBatchHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
  ) {
    super(projects, tasks);
  }
}
@CommandHandler(CreateTaskCommand)
export class NestCreateTaskHandler extends CreateTaskHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    @Inject(RESOURCE_IDS) ids: IdGenerator,
    uow: UnitOfWork,
    eventBus: EventBus,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
    @Inject(TASK_TYPE_REPOSITORY) types: TypeRepository,
  ) {
    super(
      projects,
      tasks,
      clock,
      ids,
      uow,
      {
        publish: async (data) => {
          await eventBus.publish(new TaskAssignedEvent(data));
        },
      },
      listViews,
      types,
    );
  }
}
@CommandHandler(UpdateTaskCommand)
export class NestUpdateTaskHandler extends UpdateTaskHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
    @Inject(TASK_TYPE_REPOSITORY) types: TypeRepository,
  ) {
    super(projects, tasks, clock, uow, listViews, types);
  }
}
@CommandHandler(ChangeTaskStatusCommand)
export class NestChangeTaskStatusHandler extends ChangeTaskStatusHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    eventBus: EventBus,
    commandBus: CommandBus,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
  ) {
    super(
      projects,
      tasks,
      clock,
      uow,
      {
        publish: async (data) => {
          await eventBus.publish(new TaskReviewRequestedEvent(data));
          commandBus.send(
            new CreateApprovalRequestCommand({
              subject: { type: 'task', id: data.taskId, label: data.taskTitle },
              scope: {
                type: 'project',
                id: data.projectId,
                label: data.projectName,
              },
              participants: { projectManager: [data.managerId] },
            }),
          );
        },
      },
      listViews,
    );
  }
}
@CommandHandler(AssignTaskCommand)
export class NestAssignTaskHandler extends AssignTaskHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    eventBus: EventBus,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
  ) {
    super(
      projects,
      tasks,
      clock,
      uow,
      {
        publish: async (data) => {
          await eventBus.publish(new TaskAssignedEvent(data));
        },
      },
      listViews,
    );
  }
}
@CommandHandler(DeleteTaskCommand)
export class NestDeleteTaskHandler extends DeleteTaskHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
    @Inject(LIST_VIEW_PROJECTOR) listViews: ListViewProjector,
  ) {
    super(projects, tasks, clock, uow, listViews);
  }
}
export const ResourceCqrsHandlers = [
  NestListProjectsHandler,
  NestGetProjectHandler,
  NestCreateProjectHandler,
  NestUpdateProjectHandler,
  NestArchiveProjectHandler,
  NestRestoreProjectHandler,
  NestDeleteProjectHandler,
  NestSetProjectManagerHandler,
  NestListMembersHandler,
  NestAddProjectMemberHandler,
  NestRemoveProjectMemberHandler,
  NestListTasksHandler,
  NestListMyTasksHandler,
  NestGetTaskHandler,
  NestGetTaskCustomFieldsBatchHandler,
  NestCreateTaskHandler,
  NestUpdateTaskHandler,
  NestChangeTaskStatusHandler,
  NestAssignTaskHandler,
  NestDeleteTaskHandler,
];
