import {
  addMember,
  requireActive,
  requireMember,
  requireReassignee,
  setManager,
  Project,
} from './project';

const project = (): Project =>
  Project.reconstitute({
    id: 'p',
    key: 'PM',
    name: 'Project',
    status: 'active',
    managerId: 'old',
    managerAssignedBy: 'creator',
    managerAssignedAt: 'before',
    members: [{ userId: 'new', addedBy: 'creator', addedAt: 'before' }],
    createdBy: 'creator',
    createdAt: 'before',
    updatedAt: 'before',
    version: 1,
    deletedAt: null,
  });

describe('project invariants', () => {
  it('moves the old manager into members and records the assignment actor and time', () => {
    const p = project();
    expect(setManager(p, 'new', 'actor', 'now')).toBe(true);
    expect(p.managerId).toBe('new');
    expect(p.managerAssignedBy).toBe('actor');
    expect(p.managerAssignedAt).toBe('now');
    expect(p.members).toEqual([
      { userId: 'old', addedBy: 'actor', addedAt: 'now' },
    ]);
    expect(setManager(p, 'new', 'actor', 'later')).toBe(false);
    expect(p.managerAssignedAt).toBe('now');
  });
  it('rejects duplicate participants and manager removal', () => {
    const p = project();
    expect(() => addMember(p, 'old', 'actor', 'now')).toThrow(
      expect.objectContaining({ code: 'MEMBER_EXISTS' }),
    );
    expect(() => addMember(p, 'new', 'actor', 'now')).toThrow(
      expect.objectContaining({ code: 'MEMBER_EXISTS' }),
    );
    expect(() => requireMember(p, 'old')).toThrow(
      expect.objectContaining({ code: 'MANAGER_NOT_REMOVABLE' }),
    );
    expect(() => requireMember(p, 'missing')).toThrow(
      expect.objectContaining({ code: 'MEMBER_NOT_FOUND' }),
    );
  });
  it('replays a member addition only for the same actor, user and key', () => {
    const p = project();
    const member = addMember(p, 'third', 'actor', 'now', 'key');
    expect(addMember(p, 'third', 'actor', 'later', 'key')).toBe(member);
    expect(() => addMember(p, 'third', 'other', 'later', 'key')).toThrow(
      expect.objectContaining({ code: 'MEMBER_EXISTS' }),
    );
    expect(() => addMember(p, 'third', 'actor', 'later', 'different')).toThrow(
      expect.objectContaining({ code: 'MEMBER_EXISTS' }),
    );
    expect(() => addMember(p, 'third', 'actor', 'later')).toThrow(
      expect.objectContaining({ code: 'MEMBER_EXISTS' }),
    );
  });
  it('validates a reassignee is a different participant', () => {
    const p = project();
    expect(() => requireReassignee(p, 'old', 'new')).not.toThrow();
    expect(() => requireReassignee(p, 'new', 'new')).toThrow(
      expect.objectContaining({ code: 'INVALID_REASSIGNEE' }),
    );
    expect(() => requireReassignee(p, 'missing', 'new')).toThrow(
      expect.objectContaining({ code: 'INVALID_REASSIGNEE' }),
    );
  });
  it('makes archived projects read-only', () => {
    const p = project();
    p.status = 'archived';
    expect(() => requireActive(p)).toThrow(
      expect.objectContaining({ code: 'PROJECT_ARCHIVED' }),
    );
    expect(() => setManager(p, 'new', 'actor', 'now')).toThrow(
      expect.objectContaining({ code: 'PROJECT_ARCHIVED' }),
    );
    expect(() => addMember(p, 'another', 'actor', 'now')).toThrow(
      expect.objectContaining({ code: 'PROJECT_ARCHIVED' }),
    );
  });
});
