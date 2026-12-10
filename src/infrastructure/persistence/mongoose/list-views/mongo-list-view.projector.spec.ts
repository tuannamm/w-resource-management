import { Task } from '../../../../domain/task/task';
import { Project } from '../../../../domain/project/project';
import type { Connection } from 'mongoose';
import type { UnitOfWork } from '@lib-infrastructure/database';
import { MongoListViewProjector } from './mongo-list-view.projector';

describe('MongoListViewProjector', () => {
  function setup() {
    const session = { marker: 'tx-session' };
    const projectCollection = {
      findOne: jest.fn(async () => ({ _id: 'p1', managerId: 'pm-current' })),
      insertOne: jest.fn(async () => undefined),
      updateOne: jest.fn(async () => ({ matchedCount: 1, modifiedCount: 1 })),
      updateMany: jest.fn(async () => ({ matchedCount: 1, modifiedCount: 1 })),
      deleteOne: jest.fn(async () => ({ deletedCount: 1 })),
    };
    const taskCollection = {
      findOne: jest.fn(async () => ({
        _id: 't-1',
        projectId: 'p1',
        status: 'in_review',
        approval: null,
        decidedRequestIds: [],
      })),
      insertOne: jest.fn(async () => undefined),
      updateOne: jest.fn(async () => ({ matchedCount: 1, modifiedCount: 1 })),
      updateMany: jest.fn(async () => ({ matchedCount: 1, modifiedCount: 1 })),
      deleteOne: jest.fn(async () => ({ deletedCount: 1 })),
      deleteMany: jest.fn(async () => ({ deletedCount: 2 })),
    };
    const projectsSourceCollection = {
      findOne: jest.fn(async () => ({ _id: 'p1', managerId: 'pm-current' })),
    };
    const connection = {
      db: {
        collection: jest.fn((name: string) =>
          name === 'projects' ? projectsSourceCollection : null,
        ),
      },
      models: {
        project_list_view: { collection: projectCollection },
        task_list_view: { collection: taskCollection },
      },
    } as unknown as Connection;
    const uow = {
      currentSession: jest.fn(() => session),
    } as unknown as Pick<UnitOfWork, 'currentSession'>;
    const userLabels = {
      readLabelSnapshot: jest.fn(async (id: string) =>
        id === 'missing'
          ? { label: null, profileVersion: 0 }
          : { label: `Label(${id})`, profileVersion: 2 },
      ),
    };
    const projector = new MongoListViewProjector(connection, uow, userLabels);
    return {
      projector,
      session,
      projectCollection,
      taskCollection,
      projectsSourceCollection,
      userLabels,
    };
  }

  it('passes transaction session and resolves manager/assignee labels on creates', async () => {
    const { projector, session, projectCollection, taskCollection } = setup();
    const project: Project = Project.reconstitute({
      id: 'p1',
      key: 'PRJ',
      name: 'Alpha',
      status: 'active',
      managerId: 'pm-1',
      managerAssignedBy: 'pm-1',
      managerAssignedAt: '2026-12-09T00:00:00.000Z',
      members: [],
      createdBy: 'pm-1',
      createdAt: '2026-12-09T00:00:00.000Z',
      updatedAt: '2026-12-09T00:00:00.000Z',
      version: 1,
      deletedAt: null,
    });
    await projector.onProjectCreated(project);
    expect(projectCollection.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: 'p1',
        managerName: 'Label(pm-1)',
        managerNameVersion: 2,
        participantIds: ['pm-1'],
        sourceVersion: 1,
      }),
      { session },
    );

    const task: Task = Task.reconstitute({
      id: 't1',
      projectId: 'p1',
      number: 1,
      title: 'Task 1',
      status: 'todo',
      priority: 'medium',
      assigneeId: 'missing',
      reporterId: 'pm-1',
      labels: [],
      createdBy: 'pm-1',
      createdAt: '2026-12-09T01:00:00.000Z',
      updatedAt: '2026-12-09T01:00:00.000Z',
      version: 1,
      deletedAt: null,
    });
    await projector.onTaskCreated(task, project);
    expect(taskCollection.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: 't1',
        projectKey: 'PRJ',
        projectName: 'Alpha',
        key: 'PRJ-1',
        assigneeName: null,
        assigneeNameVersion: 0,
        dueDate: null,
        approval: null,
        sourceVersion: 1,
      }),
      { session },
    );
  });

  it('guards sync updates with sourceVersion and skips task rename when project name did not change', async () => {
    const { projector, session, projectCollection, taskCollection } = setup();
    const project = Project.reconstitute({
      id: 'p1',
      key: 'PRJ',
      name: 'Same Name',
      status: 'active',
      managerId: 'pm-1',
      managerAssignedBy: 'pm-1',
      managerAssignedAt: '2026-12-09T00:00:00.000Z',
      members: [],
      createdBy: 'pm-1',
      createdAt: '2026-12-09T00:00:00.000Z',
      updatedAt: '2026-12-09T02:00:00.000Z',
      version: 2,
      deletedAt: null,
    }) as Project;

    await projector.onProjectUpdated(project, 'Same Name');
    expect(projectCollection.updateOne).toHaveBeenCalledWith(
      { _id: 'p1', sourceVersion: { $lt: 2 } },
      expect.any(Array),
      { session },
    );
    expect(taskCollection.updateMany).not.toHaveBeenCalled();

    await projector.onProjectUpdated(
      Project.reconstitute({ ...project, name: 'Renamed', version: 3 }),
      'Same Name',
    );
    expect(taskCollection.updateMany).toHaveBeenCalledWith(
      { projectId: 'p1' },
      { $set: { projectName: 'Renamed' } },
      { session },
    );
  });

  it('derives approverIds from current project managerId, guards approval rounds, and uses monotonic profileVersion', async () => {
    const {
      projector,
      session,
      projectCollection,
      taskCollection,
      projectsSourceCollection,
    } = setup();

    await projector.onApprovalRequestCreated({
      requestId: 'req-1',
      subjectType: 'timesheet',
      subjectId: 'ts-1',
    });
    expect(taskCollection.updateOne).not.toHaveBeenCalled();

    await projector.onApprovalRequestCreated({
      requestId: 'req-2',
      subjectType: 'task',
      subjectId: 't-1',
    });
    expect(projectsSourceCollection.findOne).toHaveBeenCalledWith(
      { _id: 'p1', deletedAt: null },
      { projection: { managerId: 1 }, session },
    );
    expect(taskCollection.updateOne).toHaveBeenCalledWith(
      {
        _id: 't-1',
        status: 'in_review',
        'approval.pending': { $ne: true },
        decidedRequestIds: { $ne: 'req-2' },
      },
      {
        $set: {
          approval: {
            pending: true,
            requestId: 'req-2',
            approverIds: ['pm-current'],
          },
        },
      },
      { session },
    );

    await projector.onTaskApprovalDecisionApplied({
      task: Task.reconstitute({
        id: 't-1',
        projectId: 'p1',
        number: 1,
        title: 'Task',
        status: 'done',
        priority: 'medium',
        assigneeId: 'u-1',
        reporterId: 'pm-current',
        labels: [],
        createdBy: 'pm-current',
        createdAt: '2026-12-09T00:00:00.000Z',
        updatedAt: '2026-12-09T03:00:00.000Z',
        version: 3,
        deletedAt: null,
      }),
      previousStatus: 'in_review',
      requestId: 'req-2',
    });
    expect(taskCollection.updateOne).toHaveBeenCalledWith(
      {
        _id: 't-1',
        sourceVersion: { $lt: 3 },
        decidedRequestIds: { $ne: 'req-2' },
        $or: [
          { 'approval.pending': { $ne: true } },
          { 'approval.requestId': 'req-2' },
        ],
      },
      expect.any(Array),
      { session },
    );

    await projector.onProjectManagerChanged(
      Project.reconstitute({
        id: 'p1',
        key: 'PRJ',
        name: 'Alpha',
        status: 'active',
        managerId: 'pm-new',
        managerAssignedBy: 'admin',
        managerAssignedAt: '2026-12-09T04:00:00.000Z',
        members: [],
        createdBy: 'pm-1',
        createdAt: '2026-12-09T00:00:00.000Z',
        updatedAt: '2026-12-09T04:00:00.000Z',
        version: 4,
        deletedAt: null,
      }),
    );
    expect(taskCollection.updateMany).toHaveBeenCalledTimes(1);
    expect(taskCollection.updateMany).toHaveBeenCalledWith(
      { projectId: 'p1' },
      expect.any(Array),
      { session },
    );

    await projector.onUserProfileUpdated({
      userId: 'u-1',
      displayName: '   ',
      username: 'u1_handle',
      profileVersion: 5,
    });
    expect(projectCollection.updateMany).toHaveBeenCalledWith(
      {
        managerId: 'u-1',
        $or: [
          { managerNameVersion: { $exists: false } },
          { managerNameVersion: null },
          { managerNameVersion: { $lt: 5 } },
        ],
      },
      {
        $set: {
          managerName: 'u1_handle',
          managerNameVersion: 5,
        },
      },
      { session },
    );
    expect(taskCollection.updateMany).toHaveBeenCalledWith(
      {
        assigneeId: 'u-1',
        $or: [
          { assigneeNameVersion: { $exists: false } },
          { assigneeNameVersion: null },
          { assigneeNameVersion: { $lt: 5 } },
        ],
      },
      {
        $set: {
          assigneeName: 'u1_handle',
          assigneeNameVersion: 5,
        },
      },
      { session },
    );
  });
});
