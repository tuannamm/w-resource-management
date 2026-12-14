import { Project } from '../../domain/project/project';
import { Task } from '../../domain/task/task';
import type { SchemaSnapshot } from '../../domain/type/custom-fields';
import { TaskType } from '../../domain/type/type';
import type { ProjectRepository, TaskRepository } from '../ports/resource.ports';
import type { TypeUsage } from '../ports/type.ports';
import { TypeCatalogHandler } from '../types/type-catalog.handler';
import { CreateTaskHandler, UpdateTaskHandler } from './task-command.handlers';
import { CreateTaskCommand, UpdateTaskCommand } from './task.commands';

const manager = 'manager-1';
const member = 'member-1';
const actor = { userId: manager, permissions: new Set<string>() };
const admin = { userId: 'admin', permissions: new Set(['types:manage']) };
const now = '2026-12-11T00:00:00.000Z';
const clock = { now: () => now };
const uow = { run: <T>(fn: () => Promise<T>) => fn() };

/** A task-type catalog that keeps every schema version, like the Mongo one. */
function world() {
  const project = Project.reconstitute({
    id: 'p', key: 'PM', name: 'P', status: 'active', managerId: manager,
    managerAssignedBy: manager, managerAssignedAt: now,
    members: [{ userId: member, addedBy: manager, addedAt: now }],
    createdBy: manager, createdAt: now, updatedAt: now, version: 1, deletedAt: null,
  });
  const type = new TaskType({
    id: 'ty', code: 'BUG', name: 'Bug', description: null, color: 'err', icon: 'alert',
    active: true, createdAt: now, updatedAt: now, version: 1,
  });
  const history = new Map<number, SchemaSnapshot>([[1, type.currentSchema()]]);
  const types: TypeUsage = {
    find: async () => type,
    lockActive: async () => true,
    findSchema: async (_id, version) => history.get(version) ?? null,
  };
  const catalog = new TypeCatalogHandler(
    { ...types, find: async () => type, list: async () => [type], create: async () => undefined,
      save: async () => { history.set(type.schemaVersion, type.currentSchema()); return true; } } as never,
    (state) => new TaskType(state), clock, { next: () => 'id' }, uow,
  );
  const stored = new Map<string, Task>();
  const tasks: TaskRepository = {
    find: async (id) => { const t = stored.get(id); return t ? Task.reconstitute(t.toSnapshot()) : null; },
    findMany: async (ids) => ids.map((id) => stored.get(id)).filter((t): t is Task => Boolean(t && !t.deletedAt)).map((t) => Task.reconstitute(t.toSnapshot())),
    findByIdempotency: async () => null,
    create: async (task) => { stored.set(task.id, task); },
    save: async (task) => { stored.set(task.id, Task.reconstitute(task.toSnapshot())); return true; },
    nextNumber: async () => 1, countOpen: async () => 0, reassignOpen: async () => 0,
  };
  const projects = {
    find: async () => Project.reconstitute(project.toSnapshot?.() ?? structuredClone(project)),
    lockActiveForTask: async () => true,
  } as unknown as ProjectRepository;
  let n = 0;
  const create = new CreateTaskHandler(projects, tasks, clock, { next: () => `task-${++n}` }, uow, { publish: async () => undefined }, undefined, types);
  const update = new UpdateTaskHandler(projects, tasks, clock, uow, undefined, types);
  const version = () => type.version;
  return { catalog, create, update, type, stored, version };
}
const body = { typeId: 'ty', title: 'T' };

it('tasks keep the schema version they were created with', async () => {
  const w = world();
  await w.catalog.addField(admin, 'ty', w.version(), { key: 'sev', label: 'Severity', type: 'text', required: true });
  await expect(w.create.execute(new CreateTaskCommand(actor, 'p', body))).rejects.toMatchObject({ code: 'CUSTOM_FIELD_REQUIRED' });
  const old = await w.create.execute(new CreateTaskCommand(actor, 'p', { ...body, customFields: { sev: 'high' } }));
  expect(old).toMatchObject({ schemaVersion: 2, customFields: { sev: 'high' } });

  // The admin renames and adds a required field: version 3 and 4.
  await w.catalog.updateField(admin, 'ty', 'sev', w.version(), { label: 'Sev' });
  await w.catalog.addField(admin, 'ty', w.version(), { key: 'env', label: 'Env', type: 'text', required: true });
  expect(w.type.schemaVersion).toBe(4);

  // The old task still edits against version 2: no env field, no env requirement.
  const edited = await w.update.execute(new UpdateTaskCommand(actor, old.id, { customFields: { sev: 'low' } }));
  expect(edited).toMatchObject({ schemaVersion: 2, customFields: { sev: 'low' } });
  await expect(w.update.execute(new UpdateTaskCommand(actor, old.id, { customFields: { env: 'prod' } }))).rejects.toMatchObject({ code: 'CUSTOM_FIELD_INVALID' });

  const fresh = await w.create.execute(new CreateTaskCommand(actor, 'p', { ...body, customFields: { sev: 'x', env: 'prod' } }));
  expect(fresh.schemaVersion).toBe(4);
  await expect(w.create.execute(new CreateTaskCommand(actor, 'p', { ...body, schemaVersion: 2, customFields: { sev: 'x' } }))).rejects.toMatchObject({ code: 'SCHEMA_VERSION_CONFLICT', details: { currentSchemaVersion: 4 } });
});

it('refuses a different typeId and allows the same one', async () => {
  const w = world();
  const task = await w.create.execute(new CreateTaskCommand(actor, 'p', body));
  await expect(w.update.execute(new UpdateTaskCommand(actor, task.id, { typeId: 'other' }))).rejects.toMatchObject({ code: 'TYPE_IMMUTABLE' });
  await expect(w.update.execute(new UpdateTaskCommand(actor, task.id, { typeId: 'ty', title: 'New' }))).resolves.toMatchObject({ title: 'New', typeId: 'ty' });
});

it('checks user fields against the project and old tasks have no fields', async () => {
  const w = world();
  await w.catalog.addField(admin, 'ty', w.version(), { key: 'owner', label: 'Owner', type: 'user' });
  await expect(w.create.execute(new CreateTaskCommand(actor, 'p', { ...body, customFields: { owner: 'stranger' } }))).rejects.toMatchObject({ code: 'CUSTOM_FIELD_INVALID' });
  const task = await w.create.execute(new CreateTaskCommand(actor, 'p', { ...body, customFields: { owner: member } }));
  const cleared = await w.update.execute(new UpdateTaskCommand(actor, task.id, { customFields: { owner: null } }));
  expect(cleared.customFields).toEqual({});
  const legacy = Task.reconstitute({ ...w.stored.get(task.id)!.toSnapshot(), id: 'legacy' });
  const { schemaVersion: _s, customFields: _c, ...bare } = legacy.toSnapshot();
  w.stored.set('legacy', Task.reconstitute(bare));
  await expect(w.update.execute(new UpdateTaskCommand(actor, 'legacy', { customFields: { owner: member } }))).rejects.toMatchObject({ code: 'CUSTOM_FIELD_INVALID' });
  await expect(w.update.execute(new UpdateTaskCommand(actor, 'legacy', { title: 'ok' }))).resolves.toMatchObject({ schemaVersion: null, customFields: {} });
  w.stored.set('legacy', Task.reconstitute({ ...bare, schemaVersion: null as never }));
  await expect(w.update.execute(new UpdateTaskCommand(actor, 'legacy', { customFields: { owner: member } }))).rejects.toMatchObject({ code: 'CUSTOM_FIELD_INVALID' });
});

it('lets only a type manager change fields', async () => {
  const w = world();
  const input = { key: 'sev', label: 'Sev', type: 'text' as const };
  await expect(w.catalog.addField(actor, 'ty', 1, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(w.catalog.updateField(actor, 'ty', 'sev', 1, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(w.catalog.reorderFields(actor, 'ty', 1, [])).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(w.catalog.addField(admin, 'ty', 9, input)).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
  await expect(w.catalog.getSchema('ty', 7)).rejects.toMatchObject({ code: 'SCHEMA_NOT_FOUND' });
  await expect(w.catalog.getSchema('ty', 1)).resolves.toMatchObject({ version: 1, fields: [] });
});
