import { TaskComment } from './task-comment';
const actor = (userId: string, admin = false) => ({
  userId,
  permissions: new Set(admin ? ['projects:manage-all'] : []),
});
const project = { managerId: 'manager', members: [] };
const now = '2026-12-15T00:00:00.000Z';
const make = () =>
  TaskComment.create('id', 'task', 'author', '  First\nsecond  ', now);
it('trims the body and preserves plain text and line breaks', () => {
  expect(make().snapshot().body).toBe('First\nsecond');
  expect(
    TaskComment.create(
      'id',
      'task',
      'author',
      '<b>@user **text**</b>',
      now,
    ).snapshot().body,
  ).toBe('<b>@user **text**</b>');
});
it.each(['', '  \n ', 'x'.repeat(5001)])('rejects an invalid body', (body) => {
  expect(() => TaskComment.create('id', 'task', 'author', body, now)).toThrow(
    expect.objectContaining({ code: 'VALIDATION_ERROR' }),
  );
});
it('accepts 5,000 Unicode characters', () => {
  expect(
    TaskComment.create(
      'id',
      'task',
      'author',
      '😀'.repeat(5000),
      now,
    ).snapshot().body,
  ).toHaveLength(10000);
});
it.each(['manager', 'other', 'admin'])(
  'allows only the author to edit, including for %s',
  (user) => {
    expect(() =>
      make().edit(actor(user, user === 'admin'), 'edit', 1, now),
    ).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  },
);
it('increments version and exposes editedAt', () => {
  const comment = make();
  comment.edit(actor('author'), ' edited ', 1, 'later');
  expect(comment.snapshot()).toMatchObject({
    body: 'edited',
    editedAt: 'later',
    version: 2,
  });
  expect(() => comment.edit(actor('author'), 'stale', 1, now)).toThrow(
    expect.objectContaining({ code: 'CONCURRENT_UPDATE' }),
  );
});
it.each(['author', 'manager', 'admin'])(
  'allows %s to soft delete and removes capabilities',
  (user) => {
    const comment = make();
    comment.delete(actor(user, user === 'admin'), project, 1);
    expect(comment.snapshot()).toMatchObject({
      body: null,
      deleted: true,
      version: 2,
    });
    expect(comment.canEdit(actor('author'))).toBe(false);
    expect(comment.canDelete(actor('manager'), project)).toBe(false);
    expect(() => comment.edit(actor('author'), 'resurrect', 2, now)).toThrow();
  },
);
it('rejects unauthorized and stale deletes', () => {
  expect(() => make().delete(actor('other'), project, 1)).toThrow(
    expect.objectContaining({ code: 'FORBIDDEN' }),
  );
  expect(() => make().delete(actor('author'), project, 2)).toThrow(
    expect.objectContaining({ code: 'CONCURRENT_UPDATE' }),
  );
});
it('does not expose mutable aggregate state', () => {
  const comment = make();
  comment.snapshot().body = 'changed';
  expect(comment.snapshot().body).toBe('First\nsecond');
});
