import { Inject } from '@nestjs/common';
import { CommandHandler, EventBus, QueryHandler } from '@nestjs/cqrs';
import { CommandBus } from '@lib-infrastructure/events';
import {
  CreateApprovalRequestCommand,
  ReassignApproversCommand,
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
  GetTaskHandler,
  ListMyTasksHandler,
  ListTasksHandler,
} from '../../application/queries/task-query.handlers';
import {
  GetTaskQuery,
  ListMyTasksQuery,
  ListTasksQuery,
} from '../../application/queries/task.queries';
import {
  PROJECT_REPOSITORY,
  RESOURCE_CLOCK,
  RESOURCE_IDS,
  TASK_REPOSITORY,
} from '../../bootstrap/tokens';
@QueryHandler(ListProjectsQuery)
export class NestListProjectsHandler extends ListProjectsHandler {
  constructor(@Inject(PROJECT_REPOSITORY) projects: ProjectRepository) {
    super(projects);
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
  ) {
    super(projects, clock, ids);
  }
}
@CommandHandler(UpdateProjectCommand)
export class NestUpdateProjectHandler extends UpdateProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
  ) {
    super(projects, clock, uow);
  }
}
@CommandHandler(ArchiveProjectCommand)
export class NestArchiveProjectHandler extends ArchiveProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
  ) {
    super(projects, clock, uow);
  }
}
@CommandHandler(RestoreProjectCommand)
export class NestRestoreProjectHandler extends RestoreProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
  ) {
    super(projects, clock, uow);
  }
}
@CommandHandler(DeleteProjectCommand)
export class NestDeleteProjectHandler extends DeleteProjectHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
  ) {
    super(projects, clock, uow);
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
  ) {
    super(projects, clock, uow, {
      publish: async (data, scopeRevision) => {
        await eventBus.publish(new ProjectManagerChangedEvent(data));
        commandBus.send(
          new ReassignApproversCommand({
            scope: { projectId: data.projectId, label: data.projectName },
            scopeRevision,
            approvers: [data.managerId],
          }),
        );
      },
    });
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
  ) {
    super(projects, clock, uow, {
      publish: async (data) => {
        await eventBus.publish(new ProjectMemberAddedEvent(data));
      },
    });
  }
}
@CommandHandler(RemoveProjectMemberCommand)
export class NestRemoveProjectMemberHandler extends RemoveProjectMemberHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    uow: UnitOfWork,
  ) {
    super(projects, tasks, clock, uow);
  }
}
@QueryHandler(ListTasksQuery)
export class NestListTasksHandler extends ListTasksHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
  ) {
    super(projects, tasks);
  }
}
@QueryHandler(ListMyTasksQuery)
export class NestListMyTasksHandler extends ListMyTasksHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
  ) {
    super(projects, tasks);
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
@CommandHandler(CreateTaskCommand)
export class NestCreateTaskHandler extends CreateTaskHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
    @Inject(RESOURCE_IDS) ids: IdGenerator,
    uow: UnitOfWork,
    eventBus: EventBus,
  ) {
    super(projects, tasks, clock, ids, uow, {
      publish: async (data) => {
        await eventBus.publish(new TaskAssignedEvent(data));
      },
    });
  }
}
@CommandHandler(UpdateTaskCommand)
export class NestUpdateTaskHandler extends UpdateTaskHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
  ) {
    super(projects, tasks, clock);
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
  ) {
    super(projects, tasks, clock, uow, {
      publish: async (data, scopeRevision) => {
        await eventBus.publish(new TaskReviewRequestedEvent(data));
        commandBus.send(
          new CreateApprovalRequestCommand({
            subject: { type: 'task', id: data.taskId, label: data.taskTitle },
            scope: { projectId: data.projectId, label: data.projectName },
            scopeRevision,
            approvers: [data.managerId],
          }),
        );
      },
    });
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
  ) {
    super(projects, tasks, clock, uow, {
      publish: async (data) => {
        await eventBus.publish(new TaskAssignedEvent(data));
      },
    });
  }
}
@CommandHandler(DeleteTaskCommand)
export class NestDeleteTaskHandler extends DeleteTaskHandler {
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(TASK_REPOSITORY) tasks: TaskRepository,
    @Inject(RESOURCE_CLOCK) clock: Clock,
  ) {
    super(projects, tasks, clock);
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
  NestCreateTaskHandler,
  NestUpdateTaskHandler,
  NestChangeTaskStatusHandler,
  NestAssignTaskHandler,
  NestDeleteTaskHandler,
];
