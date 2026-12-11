import { Task } from '../src/domain/task/task';
import { Project } from '../src/domain/project/project';
import { assertIndexedList } from '@lib-infrastructure/database';
import { PaginationError } from '@lib-infrastructure/pagination';
import { createConnection, type Connection } from 'mongoose';
import 'reflect-metadata';
import {
  buildProjectListViewRecord,
  buildTaskListViewRecord,
} from '../src/application/read-models/list-view.mappers';
import { projectListSpec, taskListSpec } from '../src/bootstrap/list-specs';
import {
  MongoProjectListViewRepository,
  MongoTaskListViewRepository,
} from '../src/infrastructure/persistence/mongoose/list-views/list-view.repositories';
import {
  PROJECT_LIST_VIEW_COLLECTION,
  TASK_LIST_VIEW_COLLECTION,
  toProjectListViewDocument,
  toTaskListViewDocument,
} from '../src/infrastructure/persistence/mongoose/list-views/list-view.schemas';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';

let connection: Connection;
let projects: MongoProjectRepository;
let tasks: MongoTaskRepository;
let projectViews: MongoProjectListViewRepository;
let taskViews: MongoTaskListViewRepository;
const now = '2026-11-30T00:00:00.000Z';
const project = (id: string, key: string, idempotencyKey?: string): Project =>
  Project.reconstitute({
    id,
    key,
    name: 'Project',
    status: 'active',
    managerId: 'manager',
    managerAssignedBy: 'creator',
    managerAssignedAt: now,
    members: [],
    createdBy: 'creator',
    ...(idempotencyKey
      ? Project.reconstitute({ idempotencyKey })
      : Project.reconstitute({})),
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
  });
const task = (id: string, number: number, idempotencyKey?: string): Task =>
  Task.reconstitute({
    id,
    projectId: 'project',
    number,
    title: 'Task',
    status: 'todo',
    priority: 'medium',
    assigneeId: null,
    reporterId: 'creator',
    labels: [],
    createdBy: 'creator',
    ...(idempotencyKey
      ? Task.reconstitute({ idempotencyKey })
      : Task.reconstitute({})),
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
  });

beforeAll(async () => {
  connection = await createConnection(
    process.env.W1_MONGO_URI ?? 'mongodb://127.0.0.1:27028/resource_w1_test',
    // Same as DatabaseModule: no automatic index builds. Indexes must come from ensureIndexes().
    { autoIndex: false },
  ).asPromise();
  projects = new MongoProjectRepository(connection);
  tasks = new MongoTaskRepository(connection);
  projectViews = new MongoProjectListViewRepository(connection);
  taskViews = new MongoTaskListViewRepository(connection);
  await Promise.all([
    projects.ensureIndexes(),
    tasks.ensureIndexes(),
    projectViews.ensureIndexes(),
    taskViews.ensureIndexes(),
  ]);
});
afterAll(async () => {
  await connection.dropDatabase();
  await connection.close();
});
beforeEach(async () => {
  await Promise.all(
    Object.values(connection.collections).map((collection) =>
      collection.deleteMany({}),
    ),
  );
});

test('clean database + autoIndex off: ensureIndexes creates the unique indexes and blocks duplicates', async () => {
  const names = async (collection: string) =>
    (await connection.collection(collection).indexes()).map(
      (index) => index.name,
    );
  expect(await names('projects')).toEqual(
    expect.arrayContaining(['key_1', 'createdBy_1_idempotencyKey_1']),
  );
  expect(await names('tasks')).toEqual(
    expect.arrayContaining([
      'projectId_1_number_1',
      'createdBy_1_idempotencyKey_1',
    ]),
  );
  await projects.create(project('p1', 'DUP'));
  await expect(projects.create(project('p2', 'DUP'))).rejects.toMatchObject({
    code: 11000,
  });
  await tasks.create(task('t1', 1));
  await expect(tasks.create(task('t2', 1))).rejects.toMatchObject({
    code: 11000,
  });
});
test('counter assigns unique sequential numbers under concurrency', async () => {
  const numbers = await Promise.all(
    Array.from({ length: 40 }, () => tasks.nextNumber('project')),
  );
  expect([...numbers].sort((a, b) => a - b)).toEqual(
    Array.from({ length: 40 }, (_, i) => i + 1),
  );
});
test('partial idempotency indexes enforce creator and key for both collections', async () => {
  await projects.create(project('p1', 'P1', 'same'));
  await expect(
    projects.create(project('p2', 'P2', 'same')),
  ).rejects.toMatchObject({ code: 11000 });
  await projects.create(project('p3', 'P3'));
  await projects.create(project('p4', 'P4'));
  await tasks.create(task('t1', 1, 'same'));
  await expect(tasks.create(task('t2', 2, 'same'))).rejects.toMatchObject({
    code: 11000,
  });
  await tasks.create(task('t3', 3));
  await tasks.create(task('t4', 4));
});
test('conditional version write detects stale changes and retains PM metadata', async () => {
  await projects.create(project('p1', 'P1'));
  const first = (await projects.find('p1'))!;
  const stale = (await projects.find('p1'))!;
  first.name = 'changed';
  first.version = 2;
  expect(await projects.save(first, 1)).toBe(true);
  stale.name = 'stale';
  stale.version = 2;
  expect(await projects.save(stale, 1)).toBe(false);
  expect(await projects.find('p1')).toMatchObject({
    name: 'changed',
    managerAssignedAt: now,
    managerAssignedBy: 'creator',
  });
});
test('reassigns only open tasks and increments version', async () => {
  const open = task('t1', 1);
  open.assigneeId = 'member';
  const done = task('t2', 2);
  done.assigneeId = 'member';
  done.status = 'done';
  await tasks.create(open);
  await tasks.create(done);
  expect(await tasks.reassignOpen('project', 'member', 'manager', now)).toBe(1);
  expect(await tasks.find('t1')).toMatchObject({
    assigneeId: 'manager',
    version: 2,
  });
  expect(await tasks.find('t2')).toMatchObject({
    assigneeId: 'member',
    version: 1,
  });
  expect(await tasks.reassignOpen('project', 'member', 'manager', now)).toBe(0);
});

test('project_list_view passes assertIndexedList across all shapes/sorts, handles 100-char UTF-8 names, and preserves $regex search', async () => {
  const baseMs = Date.parse('2026-01-01T00:00:00.000Z');
  const docs: Record<string, unknown>[] = [];
  for (let i = 0; i < 240; i++) {
    const p = project(
      `proj-${String(i).padStart(3, '0')}`,
      `PRJ${String(i).padStart(3, '0')}`,
    );
    p.name =
      i % 5 === 0
        ? `Alpha Đánh giá ${Math.floor(i / 10)}`
        : `Beta Project ${Math.floor(i / 4)}`;
    p.status = i % 2 === 0 ? 'active' : 'archived';
    const roleSlot = Math.floor(i / 2) % 12;
    p.managerId = roleSlot === 0 ? 'user-a' : 'user-b';
    p.members =
      roleSlot === 1
        ? [{ userId: 'user-a', addedBy: 'creator', addedAt: now }]
        : [];
    p.createdAt = new Date(baseMs + Math.floor(i / 3) * 1000).toISOString();
    docs.push(toProjectListViewDocument(buildProjectListViewRecord(p, null)));
  }
  await connection
    .db!.collection(PROJECT_LIST_VIEW_COLLECTION)
    .insertMany(docs.map((doc) => ({ ...doc, typeId: 'type-a' })) as any[]);

  await assertIndexedList(projectViews.getModel(), projectListSpec, {
    sampleFilters: {
      status: 'active',
      participantIds: 'user-a',
      typeId: 'type-a',
    },
    limit: 4,
  });

  // B2 regression: 100 4-byte emoji chars and 100 Vietnamese accented chars sorted by name
  const longEmoji = '😀'.repeat(100);
  const longVi = 'ệ'.repeat(100);
  const pEmoji = project('00000000-0000-4000-8000-000000000e01', 'EMOJI1');
  pEmoji.name = longEmoji;
  const pVi = project('00000000-0000-4000-8000-000000000e02', 'VIET01');
  pVi.name = longVi;
  await connection
    .db!.collection(PROJECT_LIST_VIEW_COLLECTION)
    .insertMany([
      toProjectListViewDocument(buildProjectListViewRecord(pEmoji, null)),
      toProjectListViewDocument(buildProjectListViewRecord(pVi, null)),
    ] as any[]);

  const emojiAndViSeen: string[] = [];
  let nameCursor: string | undefined;
  while (true) {
    const page = await projectViews.list({
      sort: 'name',
      order: 'asc',
      limit: 15,
      ...(nameCursor ? { cursor: nameCursor } : {}),
    });
    for (const item of page.items) {
      if (item.name === longEmoji || item.name === longVi) {
        emojiAndViSeen.push(item.name);
      }
    }
    if (!page.pageInfo.hasNext) break;
    nameCursor = page.pageInfo.nextCursor!;
  }
  expect(emojiAndViSeen.sort()).toEqual([longEmoji, longVi].sort());

  // Existing $regex search behavior remains unchanged (D7)
  const searched = await projectViews.list({ search: 'đánh giá', limit: 50 });
  expect(searched.items).toHaveLength(48);
  expect(searched.pageInfo).toMatchObject({
    limit: 50,
    hasNext: false,
    hasPrev: false,
    nextCursor: null,
    prevCursor: null,
  });

  // Cursor traversal works across pages
  const p1 = await projectViews.list({ sort: 'key', order: 'asc', limit: 5 });
  expect(p1.items).toHaveLength(5);
  expect(p1.pageInfo.hasNext).toBe(true);
  expect(p1.pageInfo.nextCursor).toBeTruthy();
  const p2 = await projectViews.list({
    sort: 'key',
    order: 'asc',
    limit: 5,
    cursor: p1.pageInfo.nextCursor!,
  });
  expect(p2.items).toHaveLength(5);
  expect(p2.pageInfo.hasPrev).toBe(true);
  expect(p2.items[0].key > p1.items[4].key).toBe(true);
});

test('task_list_view passes assertIndexedList across all shapes/sorts, excludes non-participant historical tasks, and handles >32 projects', async () => {
  const baseMs = Date.parse('2026-02-01T00:00:00.000Z');
  const proj1 = project('proj-1', 'PRJ1');
  proj1.managerId = 'pm';
  proj1.members = [
    { userId: 'user-a', addedBy: 'pm', addedAt: now },
    { userId: 'user-b', addedBy: 'pm', addedAt: now },
  ];
  const proj2 = project('proj-2', 'PRJ2');
  proj2.managerId = 'pm';
  proj2.members = [
    { userId: 'user-a', addedBy: 'pm', addedAt: now },
    { userId: 'user-b', addedBy: 'pm', addedAt: now },
  ];
  const oldProj = project('old-removed-proj', 'OLD');
  oldProj.managerId = 'pm';

  const viewDocs: Record<string, unknown>[] = [];
  const statuses: Task['status'][] = ['todo', 'in_progress', 'done'];
  const priorities: Task['priority'][] = ['low', 'medium', 'high', 'urgent'];
  for (let i = 1; i <= 120; i++) {
    const num = 100 + i;
    const t = task(`task-${String(i).padStart(3, '0')}`, num);
    const owner = i % 2 === 0 ? proj1 : proj2;
    t.projectId = owner.id;
    t.status = statuses[Math.floor((i - 1) / 2) % 3];
    t.priority = priorities[Math.floor((i - 1) / 2) % 4];
    t.assigneeId = i % 4 === 0 ? 'user-b' : 'user-a';
    t.createdAt = new Date(baseMs + Math.floor(i / 2) * 1000).toISOString();
    t.updatedAt = t.createdAt;
    viewDocs.push(
      toTaskListViewDocument(buildTaskListViewRecord(t, owner, null)),
    );
  }

  for (let i = 1; i <= 80; i++) {
    const isBefore = i <= 40;
    const num = isBefore ? i : 200 + i;
    const historical = task(`hist-${String(i).padStart(3, '0')}`, num);
    historical.projectId = oldProj.id;
    historical.status = 'done';
    historical.assigneeId = 'user-a';
    historical.createdAt = new Date(
      isBefore
        ? baseMs - 10_000_000 + i * 1000
        : baseMs + 10_000_000 + i * 1000,
    ).toISOString();
    historical.updatedAt = historical.createdAt;
    viewDocs.push(
      toTaskListViewDocument(
        buildTaskListViewRecord(historical, oldProj, null),
      ),
    );
  }

  const fortyProjects = Array.from(
    { length: 40 },
    (_, i) => `many-proj-${String(i + 1).padStart(2, '0')}`,
  );
  for (let i = 0; i < fortyProjects.length; i++) {
    const manyProj = project(
      fortyProjects[i],
      `MP${String(i + 1).padStart(2, '0')}`,
    );
    manyProj.managerId = 'user-many';
    for (let j = 0; j < 2; j++) {
      const idx = i * 2 + j + 1;
      const t = task(`many-task-${String(idx).padStart(3, '0')}`, idx);
      t.projectId = manyProj.id;
      t.status = j === 0 ? 'todo' : 'in_progress';
      t.assigneeId = 'user-many';
      t.createdAt = new Date(baseMs + idx * 1000).toISOString();
      t.updatedAt = t.createdAt;
      viewDocs.push(
        toTaskListViewDocument(buildTaskListViewRecord(t, manyProj, null)),
      );
    }
  }
  await connection
    .db!.collection(TASK_LIST_VIEW_COLLECTION)
    .insertMany(
      viewDocs.map((doc) => ({ ...doc, typeId: 'type-a' })) as any[],
    );

  const taskIndexes = await taskViews.getModel().collection.indexes();
  const indexKeys = taskIndexes.map((idx) => Object.keys(idx.key ?? {}));
  expect(indexKeys).toContainEqual(['assigneeId']);
  expect(indexKeys).not.toContainEqual(['participantIds', 'number', '_id']);
  expect(indexKeys).not.toContainEqual(['participantIds', 'createdAt', '_id']);
  expect(indexKeys).not.toContainEqual([
    'participantIds',
    'status',
    'number',
    '_id',
  ]);
  expect(indexKeys).not.toContainEqual([
    'participantIds',
    'status',
    'createdAt',
    '_id',
  ]);

  await assertIndexedList(taskViews.getModel(), taskListSpec, {
    sampleFilters: {
      projectId: 'proj-1',
      participantIds: 'user-a',
      status: 'todo',
      assigneeId: 'user-a',
      priority: 'medium',
      typeId: 'type-a',
    },
    limit: 4,
  });

  // >32 projects /me/tasks uses direct { assigneeId, participantIds } index without $or or $in
  const manyPage1 = await taskViews.list({
    scope: { assigneeId: 'user-many', participantId: 'user-many' },
    sort: 'number',
    order: 'desc',
    limit: 5,
  });
  expect(manyPage1.items).toHaveLength(5);
  expect(manyPage1.pageInfo.hasNext).toBe(true);
  const manyPage2 = await taskViews.list({
    scope: { assigneeId: 'user-many', participantId: 'user-many' },
    sort: 'number',
    order: 'desc',
    limit: 5,
    cursor: manyPage1.pageInfo.nextCursor!,
  });
  expect(manyPage2.items).toHaveLength(5);
  expect(manyPage2.items[0].id).not.toBe(manyPage1.items[4].id);

  const page1 = await taskViews.list({
    scope: { projectId: 'proj-1' },
    sort: 'number',
    order: 'desc',
    limit: 4,
  });
  expect(page1.items.map((t) => t.number)).toEqual([220, 218, 216, 214]);
  expect(page1.pageInfo.hasNext).toBe(true);
  expect(page1.pageInfo.hasPrev).toBe(false);
  const page2 = await taskViews.list({
    scope: { projectId: 'proj-1' },
    sort: 'number',
    order: 'desc',
    limit: 4,
    cursor: page1.pageInfo.nextCursor!,
  });
  expect(page2.items.map((t) => t.number)).toEqual([212, 210, 208, 206]);
  expect(page2.pageInfo.hasPrev).toBe(true);

  const myTasks = await taskViews.list({
    scope: { assigneeId: 'user-a', participantId: 'user-a' },
    sort: 'number',
    order: 'desc',
    limit: 5,
    anchor: 'task-004', // assigned to user-b -> outside baseScope!
  });
  expect(myTasks.items.every((t) => t.assigneeId === 'user-a')).toBe(true);
  expect(myTasks.items.every((t) => t.projectId !== 'old-removed-proj')).toBe(
    true,
  );
  expect(myTasks.pageInfo.hasPrev).toBe(false);

  const expectCursorMismatch = async (promise: Promise<unknown>) => {
    try {
      await promise;
      throw new Error('Expected PaginationError CURSOR_MISMATCH');
    } catch (err) {
      expect(err).toBeInstanceOf(PaginationError);
      expect((err as PaginationError).reason).toBe('CURSOR_MISMATCH');
    }
  };
  const proj1Cursor = page1.pageInfo.nextCursor!;
  const myTasksCursor = myTasks.pageInfo.nextCursor!;
  await expectCursorMismatch(
    taskViews.list({
      scope: { projectId: 'proj-2' },
      sort: 'number',
      order: 'desc',
      limit: 4,
      cursor: proj1Cursor,
    }),
  );
  await expectCursorMismatch(
    taskViews.list({
      scope: { assigneeId: 'user-a', participantId: 'user-a' },
      sort: 'number',
      order: 'desc',
      limit: 4,
      cursor: proj1Cursor,
    }),
  );
  await expectCursorMismatch(
    taskViews.list({
      scope: { projectId: 'proj-1' },
      sort: 'number',
      order: 'desc',
      limit: 5,
      cursor: myTasksCursor,
    }),
  );
  await connection
    .db!.collection(PROJECT_LIST_VIEW_COLLECTION)
    .insertMany([
      toProjectListViewDocument(
        buildProjectListViewRecord(project('r1-p-1', 'R1P1'), null),
      ),
      toProjectListViewDocument(
        buildProjectListViewRecord(project('r1-p-2', 'R1P2'), null),
      ),
    ] as any[]);
  const projectPage = await projectViews.list({
    sort: 'createdAt',
    order: 'desc',
    limit: 1,
  });
  const projectCursor = projectPage.pageInfo.nextCursor!;
  await expectCursorMismatch(
    taskViews.list({
      scope: { projectId: 'proj-1' },
      sort: 'createdAt',
      order: 'desc',
      limit: 1,
      cursor: projectCursor,
    }),
  );
  await expectCursorMismatch(
    taskViews.list({
      scope: { assigneeId: 'user-a', participantId: 'user-a' },
      sort: 'createdAt',
      order: 'desc',
      limit: 1,
      cursor: projectCursor,
    }),
  );
});
