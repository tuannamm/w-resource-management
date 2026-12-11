import { ProjectType, type CatalogType } from '../../domain/type/type';
import type { TypeRepository } from '../ports/type.ports';
import { useType } from '../resource-support';
import { TypeCatalogHandler } from './type-catalog.handler';

const admin = { userId: 'a', permissions: new Set(['types:manage']) };
const member = { userId: 'm', permissions: new Set<string>() };
const input = {
  code: 'BUG',
  name: 'Bug',
  color: 'err' as const,
  icon: 'alert' as const,
};

function setup() {
  const rows = new Map<string, CatalogType>();
  const repository: TypeRepository = {
    find: async (id) => rows.get(id) ?? null,
    list: async () => [...rows.values()],
    create: async (type) => {
      if ([...rows.values()].some((row) => row.code === type.code))
        throw Object.assign(new Error('duplicate'), { code: 11000 });
      rows.set(type.id, type);
    },
    save: async () => true,
    findSchema: async () => null,
    lockActive: async (id) => rows.get(id)?.active === true,
  };
  let next = 0;
  const handler = new TypeCatalogHandler(
    repository,
    (state) => new ProjectType(state),
    { now: () => '2026-12-10T00:00:00.000Z' },
    { next: () => `t${++next}` },
    { run: (fn) => fn() },
  );
  return { repository, handler };
}

it('requires types:manage for every write but not for reading', async () => {
  const { handler } = setup();
  const forbidden = expect.objectContaining({ code: 'FORBIDDEN' });
  await expect(handler.create(member, input)).rejects.toEqual(forbidden);
  await expect(
    handler.update(member, 't1', { name: 'x', version: 1 }),
  ).rejects.toEqual(forbidden);
  await expect(handler.setActive(member, 't1', false, 1)).rejects.toEqual(
    forbidden,
  );
  await expect(handler.list()).resolves.toEqual({ items: [] });
});

it('keeps codes unique, versions updates and lists active types first', async () => {
  const { handler } = setup();
  const bug = await handler.create(admin, input);
  expect(bug).toEqual({
    ...input,
    id: 't1',
    description: null,
    active: true,
    version: 1,
  });
  await expect(handler.create(admin, input)).rejects.toMatchObject({
    code: 'TYPE_CODE_TAKEN',
  });
  await handler.create(admin, { ...input, code: 'ART', name: 'Art' });
  await expect(
    handler.setActive(admin, bug.id, false, 9),
  ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
  await expect(handler.setActive(admin, 'nope', false, 1)).rejects.toMatchObject(
    { code: 'TYPE_NOT_FOUND' },
  );
  // Deactivating ART moves it behind the still-active BUG despite its name.
  await handler.setActive(admin, 't3', false, 1);
  expect((await handler.list()).items.map((type) => type.code)).toEqual([
    'BUG',
    'ART',
  ]);
});

it('lets only an existing active type be newly referenced', async () => {
  const { handler, repository } = setup();
  const bug = await handler.create(admin, input);
  await expect(useType(repository, bug.id)).resolves.toBeUndefined();
  await handler.setActive(admin, bug.id, false, 1);
  await expect(useType(repository, bug.id)).rejects.toMatchObject({
    code: 'TYPE_INACTIVE',
  });
  await expect(useType(repository, 'nope')).rejects.toMatchObject({
    code: 'TYPE_NOT_FOUND',
  });
});
