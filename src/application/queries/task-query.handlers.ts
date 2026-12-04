import type { Project } from '../../domain/project/project';
import type {
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import { loadProject, loadTask } from '../resource-support';
import { taskView } from '../resource-view';

import { GetTaskQuery, ListMyTasksQuery, ListTasksQuery } from './task.queries';
export class ListTasksHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
  ) {}
  async execute({ actor, projectId, filter }: ListTasksQuery) {
    const project = await loadProject(this.projects, projectId, actor);
    const result = await this.tasks.list({
      ...filter,
      scope: { projectId },
    });
    return {
      ...result,
      items: result.items.map((task) => taskView(task, project)),
    };
  }
}

export class ListMyTasksHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
  ) {}
  async execute({ actor, filter }: ListMyTasksQuery) {
    const projects: Project[] = [];
    let cursor: string | undefined;
    do {
      const found = await this.projects.list({
        participantId: actor.userId,
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      projects.push(...found.items);
      cursor = found.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    const byId = new Map(projects.map((project) => [project.id, project]));
    const result = await this.tasks.list({
      ...filter,
      scope: {
        projectIds: [...byId.keys()],
        assigneeId: actor.userId,
      },
    });
    return {
      items: result.items.map((task) =>
        taskView(task, byId.get(task.projectId)!),
      ),
      pageInfo: result.pageInfo,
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
