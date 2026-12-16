import type { TaskAssignment } from '../ports/resource-command-receipts.port';
import type { ResourceCommandReader } from '../ports/resource-command-reader.port';
import type {
  Clock,
  ProjectRepository,
  TaskRepository,
} from '../ports/resource.ports';
import type { ListViewProjector } from '../ports/list-views.ports';
import type {
  TaskAssignedPublisher,
  TransactionRunner,
} from '../ports/task-completion.ports';
import { fail, saveTask } from '../resource-support';

export class ReassignUserTasksHandler {
  constructor(
    private readonly reader: ResourceCommandReader,
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly clock: Clock,
    private readonly views: ListViewProjector,
    private readonly events: TaskAssignedPublisher,
    private readonly uow: TransactionRunner,
  ) {}

  execute(userId: string) {
    return this.uow.run(async () => {
      const tasks = await this.reader.openTasks(userId);
      const projects = new Map(
        (
          await this.projects.findMany([
            ...new Set(tasks.map((task) => task.projectId)),
          ])
        ).map((project) => [project.id, project]),
      );
      // Validate every project before changing any task, including archived projects.
      for (const task of tasks) {
        const project = projects.get(task.projectId);
        if (!project)
          return fail('PROJECT_NOT_FOUND', 'Task project not found');
        if (project.managerId === userId)
          fail(
            'MANAGER_UNCHANGED',
            'Choose a different project manager before reassigning tasks',
          );
      }
      for (const managerId of new Set(
        [...projects.values()].map((project) => project.managerId),
      ))
        await this.reader.requireActiveUser(managerId);
      for (const project of projects.values())
        await this.reader.lockManager(project);
      const assignments: TaskAssignment[] = [];
      for (const task of tasks) {
        const project = projects.get(task.projectId)!;
        assignments.push({ taskId: task.id, previousAssigneeId: userId, newAssigneeId: project.managerId });
        task.assign(project.managerId);
        await saveTask(this.tasks, this.clock, task);
        await this.views.onTaskAssigned(task);
        await this.events.publish({
          taskId: task.id,
          projectId: project.id,
          typeId: task.typeId ?? null,
          taskTitle: task.title,
          projectName: project.name,
          assigneeId: project.managerId,
          previousAssigneeId: userId,
          status: task.status,
          entityVersion: task.version,
        });
      }
      return { ok: true, reassignedCount: tasks.length, assignments };
    });
  }

  restore(assignments: readonly TaskAssignment[]) {
    return this.uow.run(async () => {
      const tasks = new Map((await this.tasks.findMany(assignments.map((a) => a.taskId))).map((task) => [task.id, task]));
      const projects = new Map((await this.projects.findMany([...new Set([...tasks.values()].map((task) => task.projectId))])).map((project) => [project.id, project]));
      const restored: string[] = [];
      const skipped: { taskId: string; reason: string }[] = [];
      for (const assignment of assignments) {
        const task = tasks.get(assignment.taskId);
        const project = task ? projects.get(task.projectId) : undefined;
        const reason = !task ? 'TASK_NOT_FOUND'
          : task.status === 'done' ? 'TASK_CLOSED'
          : task.assigneeId !== assignment.newAssigneeId ? 'ASSIGNEE_CHANGED'
          : !project ? 'PROJECT_NOT_FOUND' : undefined;
        if (reason) { skipped.push({ taskId: assignment.taskId, reason }); continue; }
        task!.assign(assignment.previousAssigneeId);
        await saveTask(this.tasks, this.clock, task!);
        await this.views.onTaskAssigned(task!);
        await this.events.publish({
          taskId: task!.id, projectId: project!.id, typeId: task!.typeId ?? null,
          taskTitle: task!.title, projectName: project!.name, assigneeId: assignment.previousAssigneeId,
          previousAssigneeId: assignment.newAssigneeId, status: task!.status, entityVersion: task!.version,
        });
        restored.push(task!.id);
      }
      return { ok: true, restored, skipped };
    });
  }

}
