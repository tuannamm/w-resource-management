import { canSeeProject } from '../../domain/project/project-access';
import type {
  ProjectListViewReader,
  TaskListViewReader,
} from '../ports/list-views.ports';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import { toTaskListItem } from '../read-models/list-view.mappers';
import { canReadAll, fail, loadTask } from '../resource-support';
import { taskView } from '../resource-view';

import {
  GetTaskCustomFieldsBatchQuery,
  GetTaskQuery,
  ListMyTasksQuery,
  ListTasksQuery,
} from './task.queries';
export class ListTasksHandler {
  constructor(
    private readonly projectViews: ProjectListViewReader,
    private readonly taskViews: TaskListViewReader,
  ) {}
  async execute({ actor, projectId, filter }: ListTasksQuery) {
    const project = await this.projectViews.findById(projectId);
    const unrestricted = canReadAll(actor);
    if (!project || (!unrestricted && !project.participantIds.includes(actor.userId))) {
      return fail('PROJECT_NOT_FOUND', 'Project not found');
    }
    const result = await this.taskViews.list({
      ...filter,
      scope: {
        projectId,
        ...(unrestricted ? {} : { participantId: actor.userId }),
      },
    });
    return {
      ...result,
      items: result.items.map(toTaskListItem),
    };
  }
}

export class ListMyTasksHandler {
  constructor(private readonly taskViews: TaskListViewReader) {}
  async execute({ actor, filter }: ListMyTasksQuery) {
    const result = await this.taskViews.list({
      ...filter,
      scope: {
        assigneeId: actor.userId,
        participantId: actor.userId,
      },
    });
    return {
      ...result,
      items: result.items.map(toTaskListItem),
    };
  }
}

export class GetTaskHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
  ) {}
  async execute({ actor, id }: GetTaskQuery) {
    const { task, project } = await loadTask(
      this.projects,
      this.tasks,
      id,
      actor,
    );
    return taskView(task, project);
  }
}

export interface TaskCustomFieldsBatchItem {
  taskId: string;
  typeId: string | null;
  schemaVersion: number | null;
  customFields: Record<string, unknown>;
}

export class GetTaskCustomFieldsBatchHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
  ) {}
  async execute({
    actor,
    taskIds,
  }: GetTaskCustomFieldsBatchQuery): Promise<{
    items: TaskCustomFieldsBatchItem[];
  }> {
    const tasks = await this.tasks.findMany(taskIds);
    if (!tasks.length) return { items: [] };
    const projectIds = [...new Set(tasks.map((task) => task.projectId))];
    const projects = new Map(
      (await this.projects.findMany(projectIds)).map((project) => [
        project.id,
        project,
      ]),
    );
    return {
      items: tasks
        .filter((task) => {
          if (task.deletedAt) return false;
          const project = projects.get(task.projectId);
          return (
            project !== undefined &&
            !project.deletedAt &&
            canSeeProject(actor, project)
          );
        })
        .map((task) => ({
          taskId: task.id,
          typeId: task.typeId ?? null,
          schemaVersion: task.schemaVersion ?? null,
          customFields: task.customFields ?? {},
        })),
    };
  }
}
