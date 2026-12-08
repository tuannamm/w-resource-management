import { test } from '@jest/globals';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { startResourceStack } from './helpers/resource-stack';

function addDays(date, amount) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}
function monday(date) {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}
function today() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  return ['year', 'month', 'day']
    .map((type) => parts.find((part) => part.type === type).value)
    .join('-');
}
const keyHeader = (key) => ({ 'idempotency-key': key });
async function eventually(read, accept, description = 'condition') {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await read();
    if (accept(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting for ${description}`);
}

// Keep running independent groups after mismatches; only missing prerequisites block dependent checks.
test('resource round through JWT → gateway → registry → TCP → real services and stores', async () => {
  const started = performance.now();
  const mismatches = [];
  const groups = [];
  let activeGroup = 'setup';
  const stack = await startResourceStack({
    onMismatch: (difference) =>
      mismatches.push({ group: activeGroup, ...difference }),
  });
  const { users, request } = stack;
  function capture(assertion, args) {
    try {
      assertion(...args);
    } catch (error) {
      mismatches.push({
        group: activeGroup,
        request: stack.lastRequest,
        message: error.message,
        expected: error.expected,
        actual: error.actual,
      });
    }
  }
  // Soft assertions collect semantic differences without hiding their HTTP reproduction.
  const check = {
    equal: (...args) => capture(assert.equal, args),
    deepEqual: (...args) => capture(assert.deepEqual, args),
    ok: (...args) => capture(assert.ok, args),
  };
  function requireValue(value, description) {
    if (!value) throw new Error(`Missing prerequisite: ${description}`);
  }
  async function runGroup(number, description, prerequisites, action) {
    activeGroup = number;
    const before = mismatches.length;
    const begin = performance.now();
    let blockedReason;
    try {
      for (const [value, label] of prerequisites) requireValue(value, label);
      await action();
    } catch (error) {
      blockedReason = error.message;
    }
    const status =
      mismatches.length > before ? 'FAIL' : blockedReason ? 'BLOCKED' : 'PASS';
    const result = {
      number,
      description,
      status,
      differences: mismatches.length - before,
      blockedReason,
      durationMs: Math.round(performance.now() - begin),
    };
    groups.push(result);
    console.info(JSON.stringify(result));
  }
  let project, firstTask, secondTask, entry, entryInput;
  const currentDay = today();
  const weekStart = addDays(monday(currentDay), -7); // A complete past week keeps the scenario independent of its run date.
  const workDate = addDays(weekStart, 1);
  let failure;
  try {
    await runGroup(
      2,
      'project permissions, idempotency, key conflict and partial PATCH',
      [],
      async () => {
        await request(
          'GET',
          '/projects',
          undefined,
          undefined,
          401,
          'UNAUTHORIZED',
        );
        await request(
          'POST',
          '/projects',
          'memberA',
          { key: 'DENY', name: 'Denied', managerId: users.memberA.id },
          403,
          'FORBIDDEN',
        );
        const projectInput = {
          key: 'PM',
          name: 'Resource E2E',
          description: 'Keep this description',
          managerId: users.memberA.id,
          startDate: '2026-01-01',
          endDate: '2026-12-31',
        };
        const projectKey = randomUUID();
        project = await request(
          'POST',
          '/projects',
          'senior',
          projectInput,
          201,
          undefined,
          keyHeader(projectKey),
        );
        requireValue(project?.id, 'project creation returned no id');
        check.equal(
          project.myRole,
          null,
          'The creator is not automatically a project participant',
        );
        check.equal(
          (await request('GET', `/projects/${project.id}`, 'memberA')).myRole,
          'manager',
        );
        check.equal(
          (
            await request(
              'POST',
              '/projects',
              'senior',
              projectInput,
              201,
              undefined,
              keyHeader(projectKey),
            )
          ).id,
          project.id,
        );
        await request(
          'POST',
          '/projects',
          'senior',
          projectInput,
          409,
          'PROJECT_KEY_CONFLICT',
          keyHeader(randomUUID()),
        );
        const renamed = await request(
          'PATCH',
          `/projects/${project.id}`,
          'memberA',
          { name: 'Renamed' },
        );
        for (const field of ['description', 'startDate', 'endDate'])
          check.deepEqual(
            renamed[field],
            projectInput[field],
            `Partial project PATCH preserves ${field}`,
          );
      },
    );
    await runGroup(
      1,
      'forwarded permissions preserve member scope and senior read-all',
      [[project?.id, 'main project']],
      async () => {
        const other = await request(
          'POST',
          '/projects',
          'senior',
          {
            key: 'OTHER',
            name: 'Outside membership',
            managerId: users.memberC.id,
          },
          201,
        );
        const mine = await request('GET', '/projects', 'memberA');
        // A duplicate-key failure is reported in group 2; permission scope remains independently testable.
        check.ok(mine.items.some((item) => item.id === project.id));
        check.ok(
          mine.items.every((item) => item.managerId === users.memberA.id),
        );
        check.ok(!mine.items.some((item) => item.id === other.id));
        check.equal(mine.total, undefined);
        check.equal(mine.pageInfo.hasPrev, false);
        check.equal(mine.pageInfo.prevCursor, null);
        const all = await request('GET', '/projects', 'senior');
        check.ok(all.items.some((item) => item.id === project.id));
        check.ok(all.items.some((item) => item.id === other.id));
        check.equal(all.total, undefined);
        check.equal(all.pageInfo.hasPrev, false);
        check.equal(all.pageInfo.prevCursor, null);

        // N5: exercise cursor forward/backward traversal, anchor, and CURSOR_MISMATCH end-to-end
        const firstPage = await request(
          'GET',
          '/projects?sort=key&order=asc&limit=1',
          'senior',
        );
        check.equal(firstPage.items.length, 1);
        check.equal(firstPage.pageInfo.hasNext, true);
        check.equal(firstPage.pageInfo.hasPrev, false);
        check.ok(firstPage.pageInfo.nextCursor);
        const secondPage = await request(
          'GET',
          `/projects?sort=key&order=asc&limit=1&cursor=${encodeURIComponent(firstPage.pageInfo.nextCursor)}`,
          'senior',
        );
        check.equal(secondPage.items.length, 1);
        check.ok(secondPage.items[0].id !== firstPage.items[0].id);
        check.equal(secondPage.pageInfo.hasPrev, true);
        check.ok(secondPage.pageInfo.prevCursor);
        const backPage = await request(
          'GET',
          `/projects?sort=key&order=asc&limit=1&cursor=${encodeURIComponent(secondPage.pageInfo.prevCursor)}`,
          'senior',
        );
        check.equal(backPage.items[0].id, firstPage.items[0].id);
        const anchored = await request(
          'GET',
          `/projects?sort=key&order=desc&limit=1&anchor=${secondPage.items[0].id}`,
          'senior',
        );
        check.equal(anchored.items[0].id, secondPage.items[0].id);
        await request(
          'GET',
          `/projects?sort=name&order=asc&limit=1&cursor=${encodeURIComponent(firstPage.pageInfo.nextCursor)}`,
          'senior',
          undefined,
          400,
          'VALIDATION_ERROR',
        );
      },
    );
    await runGroup(
      3,
      'member idempotency, hidden project and manager metadata',
      [[project?.id, 'main project']],
      async () => {
        const memberKey = randomUUID();
        const member = await request(
          'POST',
          `/projects/${project.id}/members`,
          'memberA',
          { userId: users.memberB.id },
          201,
          undefined,
          keyHeader(memberKey),
        );
        check.deepEqual(
          await request(
            'POST',
            `/projects/${project.id}/members`,
            'memberA',
            { userId: users.memberB.id },
            201,
            undefined,
            keyHeader(memberKey),
          ),
          member,
        );
        await request(
          'POST',
          `/projects/${project.id}/members`,
          'memberA',
          { userId: users.memberB.id },
          409,
          'MEMBER_EXISTS',
          keyHeader(randomUUID()),
        );
        await request(
          'GET',
          `/projects/${project.id}`,
          'memberC',
          undefined,
          404,
          'PROJECT_NOT_FOUND',
        );
        const beforeManagerChange = Date.now();
        await request('PUT', `/projects/${project.id}/manager`, 'senior', {
          userId: users.memberB.id,
        });
        const members = await request(
          'GET',
          `/projects/${project.id}/members`,
          'memberB',
        );
        check.equal(
          members.items[0].userId,
          users.memberB.id,
          'Manager appears first',
        );
        check.equal(members.items[0].role, 'manager');
        const oldManager = members.items.find(
          (item) => item.userId === users.memberA.id,
        );
        check.equal(oldManager?.role, 'member');
        for (const item of [members.items[0], oldManager]) {
          check.equal(item?.addedBy, users.senior.id);
          check.ok(
            Date.parse(item?.addedAt) >= beforeManagerChange &&
              Date.parse(item?.addedAt) <= Date.now(),
            'Manager membership metadata records setManager actor/time',
          );
        }
      },
    );
    await runGroup(
      4,
      'task numbering, assignment, strict status transitions and partial PATCH',
      [[project?.id, 'main project']],
      async () => {
        const taskInput = {
          title: 'First task',
          description: 'Keep task details',
          priority: 'high',
          dueDate: workDate,
          estimateMinutes: 120,
          labels: ['learning'],
        };
        firstTask = await request(
          'POST',
          `/projects/${project.id}/tasks`,
          'memberB',
          taskInput,
          201,
        );
        requireValue(firstTask?.id, 'firstTask creation returned no id');
        secondTask = await request(
          'POST',
          `/projects/${project.id}/tasks`,
          'memberB',
          { title: 'Second task', assigneeId: users.memberA.id },
          201,
        );
        requireValue(secondTask?.id, 'secondTask creation returned no id');
        check.equal(firstTask.number, 1);
        check.equal(firstTask.key, 'PM-1');
        check.equal(secondTask.number, 2);
        check.equal(secondTask.key, 'PM-2');
        await request(
          'POST',
          `/projects/${project.id}/tasks`,
          'memberA',
          {
            title: 'Cannot assign another member',
            assigneeId: users.memberB.id,
          },
          403,
          'FORBIDDEN',
        );
        check.equal(
          (
            await request('PUT', `/tasks/${firstTask.id}/assignee`, 'memberA', {
              assigneeId: users.memberA.id,
            })
          ).assigneeId,
          users.memberA.id,
        );
        await request(
          'POST',
          `/tasks/${firstTask.id}/status`,
          'memberA',
          { status: 'done' },
          409,
          'INVALID_TRANSITION',
        );
        for (const status of ['in_progress', 'in_review'])
          check.equal(
            (
              await request(
                'POST',
                `/tasks/${firstTask.id}/status`,
                'memberA',
                {
                  status,
                },
              )
            ).status,
            status,
          );
        await request(
          'POST',
          `/tasks/${firstTask.id}/status`,
          'memberA',
          { status: 'done' },
          409,
          'APPROVAL_PENDING',
        );
        await request(
          'POST',
          `/tasks/${firstTask.id}/status`,
          'memberB',
          { status: 'in_progress' },
          409,
          'APPROVAL_PENDING',
        );
        const taskApproval = await eventually(
          async () =>
            (
              await request(
                'GET',
                '/approvals?subjectType=task',
                'memberB',
              )
            ).items.find((item) => item.subject?.id === firstTask.id),
          Boolean,
          'task approval in PM inbox',
        );
        await request(
          'POST',
          `/approvals/${taskApproval.id}/reject`,
          'memberB',
          { note: 'Needs polish' },
        );
        const rejectedTask = await eventually(
          () => request('GET', `/tasks/${firstTask.id}`, 'memberA'),
          (task) => task.status === 'in_progress',
          'task returned to in_progress after rejection',
        );
        check.equal(rejectedTask.status, 'in_progress');
        check.equal(rejectedTask.reviewedBy, users.memberB.id);
        check.equal(rejectedTask.reviewNote, 'Needs polish');
        const retitled = await request(
          'PATCH',
          `/tasks/${firstTask.id}`,
          'memberA',
          { title: 'Retitled' },
        );
        for (const field of [
          'description',
          'priority',
          'dueDate',
          'estimateMinutes',
          'labels',
        ])
          check.deepEqual(
            retitled[field],
            taskInput[field],
            `Partial task PATCH preserves ${field}`,
          );
      },
    );
    await runGroup(
      5,
      'removal requires a valid reassignee and moves every open task',
      [
        [project?.id, 'main project'],
        [firstTask?.id, 'first task'],
        [secondTask?.id, 'second task'],
      ],
      async () => {
        const removal = `/projects/${project.id}/members/${users.memberA.id}/remove`;
        const openTasks = await request(
          'POST',
          removal,
          'memberB',
          {},
          409,
          'MEMBER_HAS_TASKS',
        );
        check.equal(openTasks.details.openTaskCount, 2);
        await request(
          'POST',
          removal,
          'memberB',
          { reassignTo: users.memberA.id },
          400,
          'INVALID_REASSIGNEE',
        );
        check.equal(
          (
            await request('POST', removal, 'memberB', {
              reassignTo: users.memberB.id,
            })
          ).reassignedTaskCount,
          2,
        );
        for (const task of [firstTask, secondTask])
          check.equal(
            (await request('GET', `/tasks/${task.id}`, 'memberB')).assigneeId,
            users.memberB.id,
          );
      },
    );
    await runGroup(
      6,
      'archive/restore/delete permissions and soft-deleted idempotency key',
      [],
      async () => {
        const lifecycleKey = randomUUID();
        const lifecycleInput = {
          key: 'LIFE',
          name: 'Lifecycle',
          managerId: users.memberB.id,
        };
        const lifecycle = await request(
          'POST',
          '/projects',
          'senior',
          lifecycleInput,
          201,
          undefined,
          keyHeader(lifecycleKey),
        );
        await request(
          'DELETE',
          `/projects/${lifecycle.id}`,
          'admin',
          undefined,
          409,
          'PROJECT_NOT_ARCHIVED',
        );
        await request(
          'POST',
          `/projects/${lifecycle.id}/archive`,
          'memberB',
          undefined,
          403,
          'FORBIDDEN',
        );
        await request('POST', `/projects/${lifecycle.id}/archive`, 'senior');
        await request(
          'POST',
          `/projects/${lifecycle.id}/tasks`,
          'memberB',
          { title: 'Archived' },
          409,
          'PROJECT_ARCHIVED',
        );
        await request('POST', `/projects/${lifecycle.id}/restore`, 'senior');
        await request('POST', `/projects/${lifecycle.id}/archive`, 'senior');
        await request(
          'DELETE',
          `/projects/${lifecycle.id}`,
          'admin',
          undefined,
          204,
        );
        await request(
          'GET',
          `/projects/${lifecycle.id}`,
          'admin',
          undefined,
          404,
          'PROJECT_NOT_FOUND',
        );
        await request(
          'POST',
          '/projects',
          'senior',
          lifecycleInput,
          409,
          'IDEMPOTENCY_KEY_USED',
          keyHeader(lifecycleKey),
        );
      },
    );
    await runGroup(
      7,
      'time entry idempotency, future date, daily limit, inclusive range and PATCH',
      [
        [project?.id, 'main project'],
        [firstTask?.id, 'task for entry'],
      ],
      async () => {
        const virtual = await request(
          'GET',
          `/me/timesheets/${weekStart}`,
          'memberB',
        );
        check.equal(virtual.id, null);
        check.equal(virtual.version, 0);
        check.equal(virtual.status, 'draft');
        check.equal(Object.keys(virtual.dailyMinutes).length, 7);
        check.equal(virtual.totalMinutes, 0);
        entryInput = {
          projectId: project.id,
          taskId: firstTask.id,
          workDate,
          durationMinutes: 60,
          billable: true,
          note: 'Original note',
        };
        const entryKey = randomUUID();
        entry = await request(
          'POST',
          '/me/time-entries',
          'memberB',
          entryInput,
          201,
          undefined,
          keyHeader(entryKey),
        );
        requireValue(entry?.id, 'entry creation returned no id');
        check.equal(
          (
            await request(
              'POST',
              '/me/time-entries',
              'memberB',
              entryInput,
              201,
              undefined,
              keyHeader(entryKey),
            )
          ).id,
          entry.id,
        );
        await request(
          'POST',
          '/me/time-entries',
          'memberB',
          { ...entryInput, workDate: addDays(currentDay, 1) },
          400,
          'FUTURE_WORK_DATE',
        );
        await request(
          'POST',
          '/me/time-entries',
          'memberB',
          { ...entryInput, durationMinutes: 1380 },
          201,
        );
        await request(
          'POST',
          '/me/time-entries',
          'memberB',
          { ...entryInput, durationMinutes: 1 },
          409,
          'DAILY_LIMIT_EXCEEDED',
        );
        const noted = await request(
          'PATCH',
          `/time-entries/${entry.id}`,
          'memberB',
          { note: 'Updated note' },
        );
        for (const field of [
          'projectId',
          'taskId',
          'workDate',
          'durationMinutes',
          'billable',
        ])
          check.deepEqual(
            noted[field],
            entryInput[field],
            `Partial time entry PATCH preserves ${field}`,
          );
        await request(
          'PATCH',
          `/time-entries/${entry.id}`,
          'memberB',
          { note: null },
          400,
          'VALIDATION_ERROR',
        );
        await request(
          'GET',
          `/me/time-entries?from=${addDays(workDate, -31)}&to=${workDate}`,
          'memberB',
          undefined,
          400,
          'VALIDATION_ERROR',
        );
        check.equal(
          (
            await request(
              'GET',
              `/me/time-entries?from=${addDays(workDate, -30)}&to=${workDate}`,
              'memberB',
            )
          ).items.length,
          2,
        );
      },
    );
    await runGroup(
      8,
      'virtual/empty weeks, locking, auto-approval for senior, rejection/resubmit/approval via w-manage-approval',
      [
        [entry?.id, 'time entry'],
        [entryInput, 'time entry input'],
      ],
      async () => {
        const empty = await request(
          'POST',
          `/me/timesheets/${weekStart}/submit`,
          'senior',
        );
        if (empty.id) {
          check.equal(empty.totalMinutes, 0);
          check.equal(empty.status, 'submitted');
          const autoApproved = await eventually(
            () => request('GET', `/timesheets/${empty.id}`, 'senior'),
            (sheet) => sheet.status === 'approved',
            'senior empty timesheet auto-approval',
          );
          check.equal(autoApproved.reviewedBy, users.senior.id);
        }
        await request(
          'GET',
          '/timesheets',
          'memberB',
          undefined,
          403,
          'FORBIDDEN',
        );
        const submitted = await request(
          'POST',
          `/me/timesheets/${weekStart}/submit`,
          'memberB',
        );
        requireValue(
          submitted.id,
          'timesheet submission failed; lock/approval checks require a stored timesheet',
        );
        check.equal(submitted.totalMinutes, 1440);
        check.equal(submitted.status, 'submitted');
        await request(
          'POST',
          '/me/time-entries',
          'memberB',
          { ...entryInput, workDate: addDays(workDate, 1) },
          409,
          'TIMESHEET_LOCKED',
        );
        await request(
          'PATCH',
          `/time-entries/${entry.id}`,
          'memberB',
          { note: 'Locked' },
          409,
          'TIMESHEET_LOCKED',
        );
        await request(
          'DELETE',
          `/time-entries/${entry.id}`,
          'memberB',
          undefined,
          409,
          'TIMESHEET_LOCKED',
        );
        const firstApproval = await eventually(
          async () =>
            (
              await request(
                'GET',
                '/approvals?subjectType=timesheet',
                'senior',
              )
            ).items.find((item) => item.subject?.id === submitted.id),
          Boolean,
          'timesheet approval in senior inbox',
        );
        await request(
          'POST',
          `/approvals/${firstApproval.id}/reject`,
          'senior',
          {},
          400,
          'VALIDATION_ERROR',
        );
        await request(
          'POST',
          `/approvals/${firstApproval.id}/reject`,
          'senior',
          { note: 'Please review' },
        );
        const rejectedSheet = await eventually(
          () => request('GET', `/timesheets/${submitted.id}`, 'senior'),
          (sheet) => sheet.status === 'rejected',
          'timesheet rejected via approval event',
        );
        check.equal(rejectedSheet.status, 'rejected');
        check.equal(rejectedSheet.reviewNote, 'Please review');
        await request('PATCH', `/time-entries/${entry.id}`, 'memberB', {
          note: 'Editable after reject',
        });
        await request('POST', `/me/timesheets/${weekStart}/submit`, 'memberB');
        const secondApproval = await eventually(
          async () =>
            (
              await request(
                'GET',
                '/approvals?subjectType=timesheet',
                'senior',
              )
            ).items.find(
              (item) =>
                item.subject?.id === submitted.id &&
                item.id !== firstApproval.id,
            ),
          Boolean,
          'second timesheet approval round in senior inbox',
        );
        await request(
          'POST',
          `/approvals/${secondApproval.id}/approve`,
          'admin',
          { note: 'Admin cannot decide' },
          403,
          'FORBIDDEN',
        );
        await request(
          'POST',
          `/approvals/${secondApproval.id}/approve`,
          'senior',
          { note: 'Accepted' },
        );
        const approved = await eventually(
          () => request('GET', `/timesheets/${submitted.id}`, 'senior'),
          (sheet) => sheet.status === 'approved',
          'timesheet approved via approval event',
        );
        check.equal(approved.status, 'approved');
        check.equal(approved.reviewedBy, users.senior.id);
        check.equal(approved.reviewNote, 'Accepted');
        await request(
          'PATCH',
          `/time-entries/${entry.id}`,
          'memberB',
          { note: 'Still locked after approval' },
          409,
          'TIMESHEET_LOCKED',
        );
        for (const action of ['approve', 'reject', 'reopen']) {
          await request(
            'POST',
            `/timesheets/${submitted.id}/${action}`,
            'senior',
            {},
            404,
          );
        }
      },
    );
    await runGroup(
      9,
      'directory excludes disabled users from items/count and supports repeated ids',
      [],
      async () => {
        const directoryBefore = await request(
          'GET',
          '/directory/users?limit=100',
          'memberA',
        );
        const locked = await request(
          'POST',
          '/users',
          'admin',
          {
            username: 'e2e-locked',
            email: 'locked@example.invalid',
            firstName: 'Locked',
            lastName: 'Resource',
          },
          201,
        );
        check.equal(
          (await request('GET', '/directory/users?limit=100', 'memberA')).total,
          directoryBefore.total + 1,
        );
        await request(
          'PATCH',
          `/users/${locked.userId}/status`,
          'admin',
          { enabled: false },
          204,
        );
        check.equal(
          (await request('GET', `/users/${locked.userId}`, 'admin')).enabled,
          false,
        );
        const directoryAfter = await request(
          'GET',
          '/directory/users?limit=100',
          'memberA',
        );
        check.equal(directoryAfter.total, directoryBefore.total);
        check.ok(
          directoryAfter.items.every((user) => user.userId !== locked.userId),
        );
        const selected = await request(
          'GET',
          `/directory/users?ids=${users.memberA.id}&ids=${locked.userId}&ids=${users.memberB.id}`,
          'memberA',
        );
        check.deepEqual(
          new Set(selected.items.map((user) => user.userId)),
          new Set([users.memberA.id, users.memberB.id]),
        );
        check.equal(selected.total, 2);
      },
    );
    await runGroup(
      10,
      'senior-manager seed receives all five resource permissions',
      [],
      async () => {
        const access = await request('GET', '/me/access', 'senior');
        for (const permission of [
          'projects:create',
          'projects:read-all',
          'projects:manage-all',
          'timesheets:read-all',
          'approvals:decide',
        ])
          check.ok(
            access.permissions.includes(permission),
            `Senior seed grant includes ${permission}`,
          );
        check.ok(!access.permissions.includes('timesheets:approve'));
        check.ok(!access.permissions.includes('projects:delete'));
      },
    );
  } catch (error) {
    failure = error;
  } finally {
    try {
      await stack.close();
    } catch (error) {
      failure = failure
        ? new AggregateError([failure, error], 'Scenario and cleanup failed')
        : error;
    }
  }
  const report = {
    durationMs: Math.round(performance.now() - started),
    groups: groups.sort((a, b) => a.number - b.number),
    mismatches,
    cleanupError: failure?.message,
  };
  if (process.env.RESOURCE_E2E_REPORT)
    writeFileSync(
      process.env.RESOURCE_E2E_REPORT,
      JSON.stringify(report, null, 2),
    );
  console.info(`E2E_REPORT ${JSON.stringify(report)}`);
  if (failure) throw failure;
  assert.equal(groups.length, 10, 'All ten groups were attempted');
  assert.equal(
    groups.filter((group) => group.status !== 'PASS').length,
    0,
    `See E2E_REPORT; failed groups: ${groups
      .filter((group) => group.status !== 'PASS')
      .map((group) => group.number)
      .join(', ')}`,
  );
}, 180000);
