import { createConnection, type Connection } from 'mongoose';
import 'reflect-metadata';
import type { Project } from '../src/domain/project/project';
import type { Task } from '../src/domain/task/task';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';

let connection: Connection;
let projects: MongoProjectRepository;
let tasks: MongoTaskRepository;
const now = '2026-11-30T00:00:00.000Z';
const project = (
  id: string,
  key: string,
  idempotencyKey?: string,
): Project => ({
  id,
  key,
  name: 'Project',
  status: 'active',
  managerId: 'manager',
  managerAssignedBy: 'creator',
  managerAssignedAt: now,
  members: [],
  createdBy: 'creator',
  ...(idempotencyKey ? { idempotencyKey } : {}),
  createdAt: now,
  updatedAt: now,
  version: 1,
  deletedAt: null,
});
const task = (id: string, number: number, idempotencyKey?: string): Task => ({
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
  ...(idempotencyKey ? { idempotencyKey } : {}),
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
  await Promise.all([projects.ensureIndexes(), tasks.ensureIndexes()]);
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
