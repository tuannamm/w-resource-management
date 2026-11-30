import {
  canAssignTask,
  canEditTask,
  canManageProject,
  canSeeProject,
  isParticipant,
  type Actor,
} from './project-access';

const project = {
  managerId: 'pm',
  members: [{ userId: 'member' }, { userId: 'other' }],
};
const actor = (userId: string, ...permissions: string[]): Actor => ({
  userId,
  permissions: new Set(permissions),
});

describe('project access', () => {
  it.each([
    [actor('pm'), true, true],
    [actor('member'), true, false],
    [actor('outsider'), false, false],
    [actor('outsider', 'projects:read-all'), true, false],
    [actor('outsider', 'projects:manage-all'), true, true],
  ])('separates visibility and management for %o', (who, visible, manage) => {
    expect(canSeeProject(who, project)).toBe(visible);
    expect(canManageProject(who, project)).toBe(manage);
  });

  it('recognizes only the manager and members as participants', () => {
    expect(isParticipant(actor('pm'), project)).toBe(true);
    expect(isParticipant(actor('member'), project)).toBe(true);
    expect(
      isParticipant(actor('outsider', 'projects:manage-all'), project),
    ).toBe(false);
  });

  it('allows a member to edit only tasks they report or are assigned', () => {
    expect(
      canEditTask(actor('member'), project, {
        reporterId: 'member',
        assigneeId: null,
      }),
    ).toBe(true);
    expect(
      canEditTask(actor('member'), project, {
        reporterId: 'other',
        assigneeId: 'member',
      }),
    ).toBe(true);
    expect(
      canEditTask(actor('member'), project, {
        reporterId: 'other',
        assigneeId: null,
      }),
    ).toBe(false);
    expect(
      canEditTask(actor('outsider', 'projects:read-all'), project, {
        reporterId: 'outsider',
        assigneeId: null,
      }),
    ).toBe(false);
    expect(
      canEditTask(actor('outsider', 'projects:manage-all'), project, {
        reporterId: 'other',
        assigneeId: null,
      }),
    ).toBe(true);
  });

  it('limits member assignment to claiming or releasing their own task', () => {
    expect(canAssignTask(actor('member'), project, null, 'member')).toBe(true);
    expect(canAssignTask(actor('member'), project, 'member', null)).toBe(true);
    expect(canAssignTask(actor('member'), project, 'other', 'member')).toBe(
      false,
    );
    expect(canAssignTask(actor('member'), project, null, 'other')).toBe(false);
    expect(canAssignTask(actor('outsider'), project, null, 'outsider')).toBe(
      false,
    );
    expect(canAssignTask(actor('pm'), project, 'other', null)).toBe(true);
  });
});
