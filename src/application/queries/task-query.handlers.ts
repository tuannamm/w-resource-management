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
    const result = await this.tasks.list({ ...filter, projectId });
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
    let page = 1;
    let total = 0;
    do {
      const found = await this.projects.list({
        participantId: actor.userId,
        page,
        limit: 100,
      });
      projects.push(...found.items);
      total = found.total;
      page++;
    } while (projects.length < total);
    const byId = new Map(projects.map((project) => [project.id, project]));
    const result = await this.tasks.list({
      ...filter,
      projectIds: [...byId.keys()],
      assigneeId: actor.userId,
    });
    return {
      ...result,
      items: result.items.map((task) =>
        taskView(task, byId.get(task.projectId)!),
      ),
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
