import { ProjectType, type TypeState } from './type';

const state: TypeState = {
  id: 't1',
  code: 'INTERNAL',
  name: 'Internal',
  description: null,
  color: 'brand',
  icon: 'folder',
  active: true,
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
  version: 1,
};

it.each(['A', 'internal', '1AB', 'A-B', 'A'.repeat(21)])(
  'refuses the code %s',
  (code) => {
    expect(() => new ProjectType({ ...state, code })).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  },
);

it.each([null, '', '   '])('stores the description %j as null', (description) => {
  expect(new ProjectType({ ...state, description }).description).toBeNull();
  const type = new ProjectType({ ...state, description: 'x' });
  type.update({ description });
  expect(type.description).toBeNull();
});

it('updates labels but never the code, and clears an empty description', () => {
  const type = new ProjectType({ ...state, description: 'x' });
  type.update({ name: 'Nội bộ', description: '', code: 'OTHER' } as never);
  expect(type).toMatchObject({
    code: 'INTERNAL',
    name: 'Nội bộ',
    description: null,
    color: 'brand',
  });
});

it('reports whether activation changed anything', () => {
  const type = new ProjectType(state);
  expect(type.setActive(true)).toBe(false);
  expect(type.setActive(false)).toBe(true);
  expect(type.summary()).toEqual({
    id: 't1',
    code: 'INTERNAL',
    name: 'Internal',
    color: 'brand',
    icon: 'folder',
    active: false,
  });
});
