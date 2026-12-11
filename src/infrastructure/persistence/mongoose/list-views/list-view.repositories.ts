import type { UnitOfWork } from '@lib-infrastructure/database';
import { paginate } from '@lib-infrastructure/database';
import type { Connection, Model } from 'mongoose';
import type {
  ProjectListViewFilter,
  ProjectListViewReader,
  TaskListViewFilter,
  TaskListViewReader,
} from '../../../../application/ports/list-views.ports';
import type { Page } from '../../../../application/ports/resource.ports';
import type {
  ProjectListViewRecord,
  TaskListViewRecord,
} from '../../../../application/read-models/list-views.types';
import {
  projectListSpec,
  taskListSpec,
} from '../../../../bootstrap/list-specs';
import { escapeRegex } from '../persistence-mapper';
import {
  fromProjectListViewDocument,
  fromTaskListViewDocument,
  getProjectListViewModel,
  getTaskListViewModel,
} from './list-view.schemas';

export class MongoProjectListViewRepository implements ProjectListViewReader {
  private readonly model: Model<any>;

  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    this.model = getProjectListViewModel(connection);
  }

  getModel(): Model<any> {
    return this.model;
  }

  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }

  async findById(projectId: string): Promise<ProjectListViewRecord | null> {
    const document = await this.model
      .findOne({ _id: projectId })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document
      ? fromProjectListViewDocument(document as Record<string, unknown>)
      : null;
  }

  async list(
    filter: ProjectListViewFilter,
  ): Promise<Page<ProjectListViewRecord>> {
    const baseScope: Record<string, unknown> = filter.participantId
      ? { participantIds: filter.participantId }
      : {};
    const userFilter: Record<string, unknown> = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.typeId ? { typeId: filter.typeId } : {}),
      ...(filter.search
        ? {
            $or: [
              { key: { $regex: escapeRegex(filter.search), $options: 'i' } },
              { name: { $regex: escapeRegex(filter.search), $options: 'i' } },
            ],
          }
        : {}),
    };
    return paginate<ProjectListViewRecord>(this.model, {
      spec: projectListSpec,
      request: {
        sort: filter.sort,
        order: filter.order,
        limit: filter.limit,
        cursor: filter.cursor,
        anchor: filter.anchor,
      },
      baseScope,
      filter: userFilter,
      map: (doc) => fromProjectListViewDocument(doc),
    });
  }
}

export class MongoTaskListViewRepository implements TaskListViewReader {
  private readonly model: Model<any>;

  constructor(
    connection: Connection,
    private readonly uow?: Pick<UnitOfWork, 'currentSession'>,
  ) {
    this.model = getTaskListViewModel(connection);
  }

  getModel(): Model<any> {
    return this.model;
  }

  async ensureIndexes(): Promise<void> {
    await this.model.createIndexes();
  }

  async findById(taskId: string): Promise<TaskListViewRecord | null> {
    const document = await this.model
      .findOne({ _id: taskId })
      .session(this.uow?.currentSession() ?? null)
      .lean()
      .exec();
    return document
      ? fromTaskListViewDocument(document as Record<string, unknown>)
      : null;
  }

  async list(filter: TaskListViewFilter): Promise<Page<TaskListViewRecord>> {
    const baseScope: Record<string, unknown> = {};
    const userFilter: Record<string, unknown> = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.typeId ? { typeId: filter.typeId } : {}),
    };
    let routeScope: Record<string, unknown>;

    if ('projectId' in filter.scope) {
      baseScope.projectId = filter.scope.projectId;
      if (filter.scope.participantId) {
        baseScope.participantIds = filter.scope.participantId;
      }
      routeScope = { route: 'project-tasks', projectId: filter.scope.projectId };
      if (filter.assigneeId) userFilter.assigneeId = filter.assigneeId;
      if (filter.priority) userFilter.priority = filter.priority;
      if (filter.search) {
        userFilter.title = {
          $regex: escapeRegex(filter.search),
          $options: 'i',
        };
      }
    } else {
      routeScope = { route: 'my-tasks' };
      baseScope.assigneeId = filter.scope.assigneeId;
      baseScope.participantIds = filter.scope.participantId;
    }

    return paginate<TaskListViewRecord>(this.model, {
      spec: taskListSpec,
      request: {
        sort: filter.sort,
        order: filter.order,
        limit: filter.limit,
        cursor: filter.cursor,
        anchor: filter.anchor,
      },
      baseScope,
      filter: userFilter,
      routeScope,
      map: (doc) => fromTaskListViewDocument(doc),
    });
  }
}
