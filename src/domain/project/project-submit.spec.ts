import { Project, type ProjectState } from './project';
const now = '2026-12-10T10:00:00.000Z';
const ready = {
  tasks: [{ id: 'task', key: 'PS-1', status: 'done' }],
  weeks: [],
  pendingApprovals: [],
};
const actor = { userId: 'pm', permissions: new Set<string>() };
const seed = (): ProjectState => ({
  id: 'p',
  key: 'PS',
  name: 'Submit',
  status: 'active',
  managerId: 'pm',
  managerAssignedBy: 'pm',
  managerAssignedAt: now,
  members: [],
  createdBy: 'pm',
  createdAt: now,
  updatedAt: now,
  version: 1,
  deletedAt: null,
});

it('defaults old documents to round zero and reports structured readiness failures', () => {
  const p = Project.reconstitute(seed());
  expect(p.reviewRound).toBe(0);
  expect(() => p.submit(actor, { ...ready, tasks: [] }, now)).toThrow(
    expect.objectContaining({
      code: 'PROJECT_NOT_READY',
      details: { reasons: [{ code: 'NO_TASKS' }] },
    }),
  );
  expect(() => p.submit({ ...actor, userId: 'sm' }, ready, now)).toThrow(
    expect.objectContaining({ code: 'NOT_PROJECT_MANAGER' }),
  );
});
it('locks submitted behavior, requires current round, requires rejection note and allows resubmission', () => {
  const p = Project.create(seed());
  p.submit(actor, ready, now);
  expect(p).toMatchObject({
    status: 'submitted',
    reviewRound: 1,
    submittedAt: now,
    submittedBy: 'pm',
  });
  for (const write of [
    () => p.archive(),
    () => p.addMember('x', 'pm', now),
    () => p.update({ name: 'X' }),
    () => p.setManager('x', 'pm', now),
    () => p.removeMember('x'),
  ]) {
    expect(write).toThrow(expect.objectContaining({ code: 'PROJECT_LOCKED' }));
  }
  expect(() => p.markReviewApproved(2, 'sm', now)).toThrow(
    expect.objectContaining({ code: 'PROJECT_NOT_SUBMITTED' }),
  );
  expect(() => p.markReviewRejected(1, 'sm', now, ' ')).toThrow(
    expect.objectContaining({ code: 'VALIDATION_ERROR' }),
  );
  p.markReviewRejected(1, 'sm', now, 'Revise');
  p.submit(actor, ready, now);
  expect(p.reviewRound).toBe(2);
  expect(p.decision).toEqual({
    by: 'sm',
    at: now,
    note: 'Revise',
    decision: 'rejected',
  });
});
it('completes permanently, archives and restores the completed state', () => {
  const p = Project.create(seed());
  p.submit(actor, ready, now);
  p.markReviewApproved(1, 'sm', now, 'Good');
  expect(() => p.update({ name: 'No' })).toThrow(
    expect.objectContaining({ code: 'PROJECT_LOCKED' }),
  );
  expect(() => p.markReviewRejected(1, 'sm', now, 'No')).toThrow(
    expect.objectContaining({ code: 'PROJECT_COMPLETED' }),
  );
  p.archive();
  p.restore();
  expect(p.status).toBe('completed');
  expect(p.decision).toEqual({
    by: 'sm',
    at: now,
    note: 'Good',
    decision: 'approved',
  });
});
it('restores legacy archived documents without statusBeforeArchive to active', () => {
  const p = Project.reconstitute({ ...seed(), status: 'archived' });
  p.restore();
  expect(p.status).toBe('active');
});
it.each([
  { status: 'completed' as const },
  { status: 'archived' as const, statusBeforeArchive: 'completed' as const },
])('never deletes a completed project (%o)', (state) => {
  const p = Project.reconstitute({ ...seed(), ...state });
  expect(() => p.delete(now)).toThrow(
    expect.objectContaining({ code: 'PROJECT_COMPLETED' }),
  );
});
