import 'reflect-metadata';
import { RequestContext } from '@lib-infrastructure/core';
import {
  entryChangeSummary,
  projectRejectedEvent,
  ProjectReviewEntryChangedEvent,
} from './project-review.events';

const fact = {
  projectId: 'p',
  projectName: 'Dự án',
  managerId: 'pm',
  submittedBy: 'pm',
  reviewRound: 1,
  actor: 'sm',
};
const entry = {
  workDate: '2026-12-07',
  durationMinutes: 60,
  taskId: 't1',
  billable: false,
};

it.each([
  ['added', null, entry, 'Thêm 1 giờ ngày 07/12/2026'],
  [
    'deleted',
    entry,
    { ...entry, deletedAt: 'now' },
    'Xóa 1 giờ ngày 07/12/2026',
  ],
  [
    'updated',
    entry,
    { ...entry, durationMinutes: 90, workDate: '2026-12-08', taskId: 't2' },
    'Sửa giờ ngày 07/12/2026: 1 giờ → 1,5 giờ, chuyển sang ngày 08/12/2026, đổi công việc',
  ],
] as const)(
  'puts a %s review entry in the activity target label',
  (operation, before, after, summary) => {
    const data = { ...fact, entryId: 'e', operation, before, after };
    expect(entryChangeSummary(data)).toBe(summary);
    expect(new ProjectReviewEntryChangedEvent(data).activity).toEqual({
      target: { type: 'project', id: 'p', label: `${summary} · Dự án` },
      scope: { projectId: 'p', label: 'Dự án' },
      detail: {
        key: 'project.review_entry_changed',
        params: {
          operation,
          projectName: 'Dự án',
          workDate: before?.workDate ?? after.workDate,
          workDateAfter: after.workDate,
          minutesBefore: before?.durationMinutes ?? null,
          minutesAfter: after.durationMinutes,
          taskChanged: !!before && before.taskId !== after.taskId,
          noteChanged: false,
          billableChanged: false,
        },
      },
    });
  },
);

it('keeps a long label within the activity limit', () => {
  const event = new ProjectReviewEntryChangedEvent({
    ...fact,
    projectName: 'x'.repeat(200),
    entryId: 'e',
    operation: 'added',
    before: null,
    after: entry,
  });
  expect(event.activity!.target.label).toHaveLength(200);
});

it('publishes system rejections as the system and reviewer rejections as the reviewer', () => {
  const data = { ...fact, requestId: 'r', decidedBy: 'x', reason: 'Lý do' };
  const actorOf = (reasonCode: 'SELF_APPROVAL_NOT_ALLOWED' | null) =>
    RequestContext.run(
      { requestId: 'req', actor: { type: 'user', id: 'pm' } },
      () => projectRejectedEvent({ ...data, reasonCode }),
    ).actor;
  expect(actorOf('SELF_APPROVAL_NOT_ALLOWED')).toEqual({
    type: 'system',
    id: 'system:project-review',
  });
  expect(actorOf(null)).toEqual({ type: 'user', id: 'pm' });
});
