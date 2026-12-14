import { requireActive } from '../../domain/project/project';
import { canManageProject, type Actor } from '../../domain/project/project-access';
import type {
  FileDisposition,
  FileDownloadUrl,
  FileLimits,
  FileOwnerScope,
  FileStoragePort,
  FileView,
  PreparedFileUpload,
} from '../ports/file-storage.ports';
import type { ProjectRepository, TaskRepository } from '../ports/resource.ports';
import { loadTask, requireTaskEditor } from '../resource-support';

export const TASK_OWNER_TYPE = 'task';

export interface PrepareTaskAttachmentRequest {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

/** Enforces task visibility, active project, and attachment role rules before calling w-file-management. */
export class TaskAttachmentHandler {
  constructor(
    private readonly projects: ProjectRepository,
    private readonly tasks: TaskRepository,
    private readonly files: FileStoragePort,
  ) {}

  private scope(taskId: string): FileOwnerScope {
    return {
      ownerType: TASK_OWNER_TYPE,
      ownerId: taskId,
    };
  }

  async prepare(
    actor: Actor,
    taskId: string,
    input: PrepareTaskAttachmentRequest,
  ): Promise<PreparedFileUpload> {
    const { task, project } = await loadTask(
      this.projects,
      this.tasks,
      taskId,
      actor,
    );
    requireActive(project);
    requireTaskEditor(actor, project, task);
    return this.files.prepareUpload({
      ...this.scope(task.id),
      actorId: actor.userId,
      fileName: input.fileName,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
    });
  }

  async confirm(
    actor: Actor,
    taskId: string,
    fileId: string,
  ): Promise<FileView> {
    const { task, project } = await loadTask(
      this.projects,
      this.tasks,
      taskId,
      actor,
    );
    requireActive(project);
    requireTaskEditor(actor, project, task);
    return this.files.confirmUpload({
      ...this.scope(task.id),
      fileId,
    });
  }

  async list(
    actor: Actor,
    taskId: string,
  ): Promise<{ items: FileView[]; limits: FileLimits }> {
    const { task } = await loadTask(this.projects, this.tasks, taskId, actor);
    const [items, limits] = await Promise.all([
      this.files.list(this.scope(task.id)),
      this.files.limits(),
    ]);
    return { items, limits };
  }

  async downloadUrl(
    actor: Actor,
    taskId: string,
    fileId: string,
    disposition: FileDisposition = 'attachment',
  ): Promise<FileDownloadUrl> {
    const { task } = await loadTask(this.projects, this.tasks, taskId, actor);
    return this.files.downloadUrl({
      ...this.scope(task.id),
      fileId,
      disposition,
    });
  }

  async delete(actor: Actor, taskId: string, fileId: string): Promise<null> {
    const { task, project } = await loadTask(
      this.projects,
      this.tasks,
      taskId,
      actor,
    );
    requireActive(project);
    const isManager = canManageProject(actor, project);
    if (!isManager) {
      requireTaskEditor(actor, project, task);
    }
    return this.files.delete({
      ...this.scope(task.id),
      fileId,
      ...(isManager ? {} : { expectedUploadedBy: actor.userId }),
    });
  }
}
