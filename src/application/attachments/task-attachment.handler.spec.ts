import { Project, type ProjectStatus } from '../../domain/project/project';
import type { Actor } from '../../domain/project/project-access';
import { Task } from '../../domain/task/task';
import { FileStorageError } from '../errors/application-error';
import type {
  FileLimits,
  FileStoragePort,
  FileView,
  PreparedFileUpload,
} from '../ports/file-storage.ports';
import type { ProjectRepository, TaskRepository } from '../ports/resource.ports';
import { TaskAttachmentHandler } from './task-attachment.handler';

const now = '2026-12-14T00:00:00.000Z';

const makeActor = (userId: string, ...permissions: string[]): Actor => ({
  userId,
  permissions: new Set(permissions),
});

function makeProject(status: ProjectStatus = 'active'): Project {
  return Project.reconstitute({
    id: 'fm-project-1',
    key: 'FM',
    name: 'fm-project',
    status,
    managerId: 'fm-manager',
    managerAssignedBy: 'fm-manager',
    managerAssignedAt: now,
    members: [
      { userId: 'fm-assignee', addedBy: 'fm-manager', addedAt: now },
      { userId: 'fm-reporter', addedBy: 'fm-manager', addedAt: now },
      { userId: 'fm-member', addedBy: 'fm-manager', addedAt: now },
    ],
    createdBy: 'fm-manager',
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
  });
}

function makeTask(
  overrides: Partial<Parameters<typeof Task.reconstitute>[0]> = {},
): Task {
  return Task.reconstitute({
    id: 'fm-task-1',
    projectId: 'fm-project-1',
    number: 1,
    title: 'fm-task',
    status: 'todo',
    priority: 'medium',
    assigneeId: 'fm-assignee',
    reporterId: 'fm-reporter',
    labels: [],
    createdBy: 'fm-reporter',
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
    ...overrides,
  });
}

const preparedUpload: PreparedFileUpload = {
  fileId: 'fm-file-1',
  upload: {
    url: 'http://localhost:9000/pm-files',
    fields: { key: 'task/fm-task-1/fm-file-1' },
  },
  expiresAt: '2026-12-14T00:05:00.000Z',
};

const fileByAssignee: FileView = {
  fileId: 'fm-file-1',
  originalName: 'fm-spec.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 1024,
  uploadedBy: 'fm-assignee',
  createdAt: now,
};

const fileByReporter: FileView = {
  fileId: 'fm-file-2',
  originalName: 'fm-diagram.png',
  mimeType: 'image/png',
  sizeBytes: 2048,
  uploadedBy: 'fm-reporter',
  createdAt: now,
};

const fileByManager: FileView = {
  fileId: 'fm-file-3',
  originalName: 'fm-notes.txt',
  mimeType: 'text/plain',
  sizeBytes: 512,
  uploadedBy: 'fm-manager',
  createdAt: now,
};

const fileLimits: FileLimits = {
  maxSizeBytes: 26214400,
  maxFilesPerOwner: 50,
  allowedMimeTypes: ['image/png', 'application/pdf'],
  inlineMimeTypes: ['image/png'],
};

function setup(
  options: {
    project?: Project | null;
    task?: Task | null;
    filesList?: FileView[];
  } = {},
) {
  const project =
    options.project === undefined ? makeProject('active') : options.project;
  const task = options.task === undefined ? makeTask() : options.task;
  const filesList = options.filesList ?? [
    fileByAssignee,
    fileByReporter,
    fileByManager,
  ];

  const projects: ProjectRepository = {
    find: jest.fn(async (id) =>
      project && project.id === id && !project.deletedAt ? project : null,
    ),
    findMany: jest.fn(async (ids) =>
      project && ids.includes(project.id) && !project.deletedAt ? [project] : [],
    ),
    findByIdempotency: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    lockManager: jest.fn(),
    lockActiveForTask: jest.fn(),
    nextApprovalRevision: jest.fn(),
  };

  const tasks: TaskRepository = {
    find: jest.fn(async (id) =>
      task && task.id === id && !task.deletedAt ? task : null,
    ),
    findMany: jest.fn(async (ids) =>
      task && ids.includes(task.id) && !task.deletedAt ? [task] : [],
    ),
    findByIdempotency: jest.fn(),
    nextNumber: jest.fn(),
    create: jest.fn(),
    save: jest.fn(),
    countOpen: jest.fn(),
    reassignOpen: jest.fn(),
  };

  const files: jest.Mocked<FileStoragePort> = {
    prepareUpload: jest.fn(async () => preparedUpload),
    confirmUpload: jest.fn(async () => fileByAssignee),
    list: jest.fn(async () => filesList),
    limits: jest.fn(async () => fileLimits),
    downloadUrl: jest.fn(async ({ disposition }) => ({
      url: `http://localhost:9000/pm-files/download?disposition=${disposition}`,
      expiresAt: '2026-12-14T00:01:00.000Z',
    })),
    delete: jest.fn(async () => null),
  };

  const handler = new TaskAttachmentHandler(projects, tasks, files);
  return { handler, files, projects, tasks };
}

describe('TaskAttachmentHandler (FM-D9)', () => {
  const expectedScope = {
    ownerType: 'task',
    ownerId: 'fm-task-1',
  };

  describe('list and downloadUrl (read access)', () => {
    it.each([
      ['manager', makeActor('fm-manager')],
      ['projects:manage-all', makeActor('fm-outsider', 'projects:manage-all')],
      ['assignee', makeActor('fm-assignee')],
      ['reporter', makeActor('fm-reporter')],
      ['non-editor project member', makeActor('fm-member')],
      ['projects:read-all viewer', makeActor('fm-outsider', 'projects:read-all')],
    ])('allows %s to list attachments and request download URLs', async (_role, actor) => {
      const { handler, files } = setup();

      await expect(handler.list(actor, 'fm-task-1')).resolves.toEqual({
        items: [fileByAssignee, fileByReporter, fileByManager],
        limits: fileLimits,
      });
      expect(files.list).toHaveBeenCalledWith(expectedScope);
      expect(files.limits).toHaveBeenCalledTimes(1);

      await expect(handler.downloadUrl(actor, 'fm-task-1', 'fm-file-1')).resolves.toEqual({
        url: 'http://localhost:9000/pm-files/download?disposition=attachment',
        expiresAt: '2026-12-14T00:01:00.000Z',
      });
      expect(files.downloadUrl).toHaveBeenCalledWith({
        ...expectedScope,
        fileId: 'fm-file-1',
        disposition: 'attachment',
      });

      await handler.downloadUrl(actor, 'fm-task-1', 'fm-file-2', 'inline');
      expect(files.downloadUrl).toHaveBeenCalledWith({
        ...expectedScope,
        fileId: 'fm-file-2',
        disposition: 'inline',
      });
    });

    it.each<ProjectStatus>(['archived', 'submitted', 'completed'])(
      'still allows reading attachments when project is %s',
      async (status) => {
        const { handler } = setup({ project: makeProject(status) });
        const actor = makeActor('fm-member');

        await expect(handler.list(actor, 'fm-task-1')).resolves.toEqual({
          items: [fileByAssignee, fileByReporter, fileByManager],
          limits: fileLimits,
        });
        await expect(
          handler.downloadUrl(actor, 'fm-task-1', 'fm-file-1', 'attachment'),
        ).resolves.toHaveProperty('url');
      },
    );

    it('denies outsider, deleted task, missing task, and missing project without calling file port', async () => {
      const outsider = makeActor('fm-outsider');
      const member = makeActor('fm-member');

      const caseOutsider = setup();
      await expect(caseOutsider.handler.list(outsider, 'fm-task-1')).rejects.toMatchObject({
        code: 'TASK_NOT_FOUND',
      });
      await expect(
        caseOutsider.handler.downloadUrl(outsider, 'fm-task-1', 'fm-file-1'),
      ).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
      expect(caseOutsider.files.list).not.toHaveBeenCalled();
      expect(caseOutsider.files.limits).not.toHaveBeenCalled();
      expect(caseOutsider.files.downloadUrl).not.toHaveBeenCalled();

      const caseDeletedTask = setup({ task: makeTask({ deletedAt: now }) });
      await expect(caseDeletedTask.handler.list(member, 'fm-task-1')).rejects.toMatchObject({
        code: 'TASK_NOT_FOUND',
      });
      expect(caseDeletedTask.files.list).not.toHaveBeenCalled();
      expect(caseDeletedTask.files.limits).not.toHaveBeenCalled();

      const caseMissingTask = setup({ task: null });
      await expect(caseMissingTask.handler.list(member, 'fm-task-1')).rejects.toMatchObject({
        code: 'TASK_NOT_FOUND',
      });

      const caseMissingProject = setup({ project: null });
      await expect(
        caseMissingProject.handler.downloadUrl(member, 'fm-task-1', 'fm-file-1'),
      ).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
    });
  });

  describe('prepare and confirm (upload access)', () => {
    const uploadInput = {
      fileName: 'fm-spec.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
    };

    it.each([
      ['manager', makeActor('fm-manager')],
      ['projects:manage-all', makeActor('fm-outsider', 'projects:manage-all')],
      ['assignee', makeActor('fm-assignee')],
      ['reporter', makeActor('fm-reporter')],
    ])('allows %s on an active project to prepare and confirm upload', async (_role, actor) => {
      const { handler, files } = setup();

      await expect(handler.prepare(actor, 'fm-task-1', uploadInput)).resolves.toEqual(
        preparedUpload,
      );
      expect(files.prepareUpload).toHaveBeenCalledWith({
        ...expectedScope,
        actorId: actor.userId,
        ...uploadInput,
      });

      await expect(handler.confirm(actor, 'fm-task-1', 'fm-file-1')).resolves.toEqual(
        fileByAssignee,
      );
      expect(files.confirmUpload).toHaveBeenCalledWith({
        ...expectedScope,
        fileId: 'fm-file-1',
      });
    });

    it('denies non-editor member, read-all viewer, and non-participant former reporter/assignee', async () => {
      const { handler, files } = setup({
        task: makeTask({ reporterId: 'fm-former-reporter' }),
      });

      for (const actor of [
        makeActor('fm-member'),
        makeActor('fm-outsider', 'projects:read-all'),
        makeActor('fm-former-reporter', 'projects:read-all'),
      ]) {
        await expect(handler.prepare(actor, 'fm-task-1', uploadInput)).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
        await expect(handler.confirm(actor, 'fm-task-1', 'fm-file-1')).rejects.toMatchObject({
          code: 'FORBIDDEN',
        });
      }
      expect(files.prepareUpload).not.toHaveBeenCalled();
      expect(files.confirmUpload).not.toHaveBeenCalled();
    });

    it.each<[ProjectStatus, string]>([
      ['archived', 'PROJECT_ARCHIVED'],
      ['submitted', 'PROJECT_LOCKED'],
      ['completed', 'PROJECT_LOCKED'],
    ])('denies prepare and confirm when project is %s (%s)', async (status, code) => {
      const { handler, files } = setup({ project: makeProject(status) });
      const manager = makeActor('fm-manager');

      await expect(handler.prepare(manager, 'fm-task-1', uploadInput)).rejects.toMatchObject({
        code,
      });
      await expect(handler.confirm(manager, 'fm-task-1', 'fm-file-1')).rejects.toMatchObject({
        code,
      });
      expect(files.prepareUpload).not.toHaveBeenCalled();
      expect(files.confirmUpload).not.toHaveBeenCalled();
    });

    it('denies outsider and deleted task on prepare and confirm', async () => {
      const outsiderCase = setup();
      await expect(
        outsiderCase.handler.prepare(makeActor('fm-outsider'), 'fm-task-1', uploadInput),
      ).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
      expect(outsiderCase.files.prepareUpload).not.toHaveBeenCalled();

      const deletedCase = setup({ task: makeTask({ deletedAt: now }) });
      await expect(
        deletedCase.handler.confirm(makeActor('fm-manager'), 'fm-task-1', 'fm-file-1'),
      ).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
      expect(deletedCase.files.confirmUpload).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    it('allows project manager and projects:manage-all to delete without expectedUploadedBy or file.list', async () => {
      for (const actor of [
        makeActor('fm-manager'),
        makeActor('fm-outsider', 'projects:manage-all'),
      ]) {
        const { handler, files } = setup();
        await expect(handler.delete(actor, 'fm-task-1', 'fm-file-1')).resolves.toBeNull();
        expect(files.list).not.toHaveBeenCalled();
        expect(files.delete).toHaveBeenCalledWith({
          ...expectedScope,
          fileId: 'fm-file-1',
        });
        expect(files.delete.mock.calls[0][0]).not.toHaveProperty(
          'expectedUploadedBy',
        );
      }
    });

    it('passes expectedUploadedBy = actor for non-manager task editors without calling file.list', async () => {
      for (const actor of [
        makeActor('fm-assignee'),
        makeActor('fm-reporter'),
      ]) {
        const { handler, files } = setup();
        await expect(handler.delete(actor, 'fm-task-1', 'fm-file-1')).resolves.toBeNull();
        expect(files.list).not.toHaveBeenCalled();
        expect(files.delete).toHaveBeenCalledWith({
          ...expectedScope,
          fileId: 'fm-file-1',
          expectedUploadedBy: actor.userId,
        });
      }
    });

    it('denies non-editor member and read-all viewer before calling file.delete or file.list', async () => {
      const { handler, files } = setup();

      await expect(
        handler.delete(makeActor('fm-member'), 'fm-task-1', 'fm-file-1'),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        handler.delete(
          makeActor('fm-outsider', 'projects:read-all'),
          'fm-task-1',
          'fm-file-1',
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(files.list).not.toHaveBeenCalled();
      expect(files.delete).not.toHaveBeenCalled();
    });

    it('propagates FILE_NOT_FOUND when file service rejects mismatched uploader or missing file', async () => {
      const { handler, files } = setup();
      files.delete.mockRejectedValueOnce(
        new FileStorageError(404, 'FILE_NOT_FOUND', 'File not found'),
      );

      await expect(
        handler.delete(makeActor('fm-assignee'), 'fm-task-1', 'fm-file-2'),
      ).rejects.toMatchObject({ statusCode: 404, code: 'FILE_NOT_FOUND' });
      expect(files.list).not.toHaveBeenCalled();
      expect(files.delete).toHaveBeenCalledWith({
        ...expectedScope,
        fileId: 'fm-file-2',
        expectedUploadedBy: 'fm-assignee',
      });
    });

    it.each<[ProjectStatus, string]>([
      ['archived', 'PROJECT_ARCHIVED'],
      ['submitted', 'PROJECT_LOCKED'],
      ['completed', 'PROJECT_LOCKED'],
    ])('denies delete when project is %s (%s)', async (status, code) => {
      const { handler, files } = setup({ project: makeProject(status) });

      await expect(
        handler.delete(makeActor('fm-manager'), 'fm-task-1', 'fm-file-1'),
      ).rejects.toMatchObject({ code });
      expect(files.list).not.toHaveBeenCalled();
      expect(files.delete).not.toHaveBeenCalled();
    });

    it('denies outsider and deleted task on delete', async () => {
      const outsiderCase = setup();
      await expect(
        outsiderCase.handler.delete(makeActor('fm-outsider'), 'fm-task-1', 'fm-file-1'),
      ).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });

      const deletedCase = setup({ task: makeTask({ deletedAt: now }) });
      await expect(
        deletedCase.handler.delete(makeActor('fm-manager'), 'fm-task-1', 'fm-file-1'),
      ).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
      expect(outsiderCase.files.delete).not.toHaveBeenCalled();
      expect(deletedCase.files.delete).not.toHaveBeenCalled();
    });
  });

  describe('file-service error propagation', () => {
    it.each([
      [422, 'FILE_TOO_LARGE', 'File exceeds max size'],
      [422, 'FILE_TYPE_NOT_ALLOWED', 'Unsupported MIME type'],
      [422, 'FILE_LIMIT_REACHED', 'Maximum attachments reached'],
      [409, 'FILE_OWNER_DELETED', 'Owner was deleted'],
      [409, 'FILE_UPLOAD_MISSING', 'Upload missing in storage'],
      [410, 'FILE_UPLOAD_EXPIRED', 'Upload URL expired'],
      [404, 'FILE_NOT_FOUND', 'File not found'],
      [503, 'SERVICE_UNAVAILABLE', 'File storage service unavailable'],
    ])('propagates %s %s unchanged from FileStoragePort', async (statusCode, code, message) => {
      const { handler, files } = setup();
      const error = new FileStorageError(statusCode, code, message);
      files.prepareUpload.mockRejectedValueOnce(error);
      files.confirmUpload.mockRejectedValueOnce(error);
      files.limits.mockRejectedValueOnce(error);
      files.delete.mockRejectedValueOnce(error);

      await expect(
        handler.prepare(makeActor('fm-manager'), 'fm-task-1', {
          fileName: 'fm-spec.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 1024,
        }),
      ).rejects.toBe(error);
      await expect(
        handler.confirm(makeActor('fm-manager'), 'fm-task-1', 'fm-file-1'),
      ).rejects.toBe(error);
      await expect(
        handler.list(makeActor('fm-manager'), 'fm-task-1'),
      ).rejects.toBe(error);
      await expect(
        handler.delete(makeActor('fm-manager'), 'fm-task-1', 'fm-file-1'),
      ).rejects.toBe(error);
    });
  });
});
