import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createConnection, type Connection } from 'mongoose';
import {
  EVENT_HEADER,
  EVENT_VERSION_HEADER,
} from '@lib-infrastructure/rabbitmq';
import { startResourceStack } from './helpers/resource-stack';

const amqp = require('amqplib');

async function eventually<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  description = 'condition',
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastValue: T | undefined;
  while (Date.now() < deadline) {
    lastValue = await read();
    if (accept(lastValue)) return lastValue;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(
    `Timed out waiting for ${description}; last value: ${JSON.stringify(lastValue)}`,
  );
}

describe('RM3 full-stack E2E: resource approval migration (gateway + resource + approval + activity-log + authz + RabbitMQ + Mongo rs)', () => {
  it('verifies all 8 mandatory migration scenarios end-to-end', async () => {
    const stack = await startResourceStack({ withActivityLog: true });
    let connection: Connection | undefined;
    let broker: any;
    let channel: any;
    try {
      const { request, users } = stack;
      connection = await createConnection(stack.mongoUri).asPromise();
      broker = await amqp.connect(stack.rabbitUri);
      channel = await broker.createChannel();

      // Hydrate memberA profile in w-identity so users collection has displayName for timesheet label.
      await request('GET', '/me', 'memberA');

      // Setup a project where memberB is PM, memberA & memberC are members.
      const project = await request(
        'POST',
        '/projects',
        'senior',
        {
          key: 'RM3',
          name: 'Approval Migration E2E',
          managerId: users.memberB.id,
        },
        201,
      );
      await request(
        'POST',
        `/projects/${project.id}/members`,
        'memberB',
        { userId: users.memberA.id },
        201,
      );
      await request(
        'POST',
        `/projects/${project.id}/members`,
        'memberB',
        { userId: users.memberC.id },
        201,
      );

      // =====================================================================
      // Scenario 1: Timesheet submit -> visible to senior-manager only (not
      // ordinary PM), reject with reason -> rejected, resubmit -> new round,
      // approve -> approved with reviewedBy.
      // =====================================================================
      const weekStart = '2026-11-30';
      const submittedTs = await request(
        'POST',
        `/me/timesheets/${weekStart}/submit`,
        'memberA',
      );
      expect(submittedTs.status).toBe('submitted');

      const tsReq1 = await eventually(
        async () =>
          (
            await request(
              'GET',
              '/approvals?subjectType=timesheet',
              'senior',
            )
          ).items.find((item: any) => item.subject?.id === submittedTs.id),
        Boolean,
        'Scenario 1: timesheet approval in senior inbox',
      );
      expect(tsReq1.approvers).toEqual([]);
      expect(tsReq1.subject.label).toContain(weekStart);

      // Ordinary PM (memberB) must NOT see timesheet approval in inbox.
      const pmInboxForTs = await request(
        'GET',
        '/approvals?subjectType=timesheet',
        'memberB',
      );
      expect(
        pmInboxForTs.items.some(
          (item: any) => item.subject?.id === submittedTs.id,
        ),
      ).toBe(false);

      // Senior rejects with reason.
      await request('POST', `/approvals/${tsReq1.id}/reject`, 'senior', {
        note: 'Missing Tuesday hours',
      });
      const rejectedTs = await eventually(
        () => request('GET', `/timesheets/${submittedTs.id}`, 'senior'),
        (sheet: any) => sheet.status === 'rejected',
        'Scenario 1: timesheet transitions to rejected',
      );
      expect(rejectedTs.reviewedBy).toBe(users.senior.id);
      expect(rejectedTs.reviewNote).toBe('Missing Tuesday hours');

      // Member resubmits -> new round.
      const resubmittedTs = await request(
        'POST',
        `/me/timesheets/${weekStart}/submit`,
        'memberA',
      );
      expect(resubmittedTs.status).toBe('submitted');
      expect(resubmittedTs).not.toHaveProperty('reviewNote');

      const tsReq2 = await eventually(
        async () =>
          (
            await request(
              'GET',
              '/approvals?subjectType=timesheet',
              'senior',
            )
          ).items.find(
            (item: any) =>
              item.subject?.id === submittedTs.id && item.id !== tsReq1.id,
          ),
        Boolean,
        'Scenario 1: second round timesheet approval in senior inbox',
      );

      // Senior approves -> timesheet becomes approved with reviewedBy.
      await request('POST', `/approvals/${tsReq2.id}/approve`, 'senior', {
        note: 'All good',
      });
      const approvedTs = await eventually(
        () => request('GET', `/timesheets/${submittedTs.id}`, 'senior'),
        (sheet: any) => sheet.status === 'approved',
        'Scenario 1: timesheet transitions to approved',
      );
      expect(approvedTs.reviewedBy).toBe(users.senior.id);
      expect(approvedTs.reviewNote).toBe('All good');

      // =====================================================================
      // Scenario 2: Member sends task for review -> PM sees in inbox;
      // reject -> in_progress + reason; resubmit + approve -> done +
      // task.completed recorded in real w-activity-log.
      // =====================================================================
      const task2 = await request(
        'POST',
        `/projects/${project.id}/tasks`,
        'memberA',
        { title: 'Scenario 2 Task', assigneeId: users.memberA.id },
        201,
      );
      await request('POST', `/tasks/${task2.id}/status`, 'memberA', {
        status: 'in_progress',
      });
      await request('POST', `/tasks/${task2.id}/status`, 'memberA', {
        status: 'in_review',
      });

      const task2Req1 = await eventually(
        async () =>
          (
            await request('GET', '/approvals?subjectType=task', 'memberB')
          ).items.find((item: any) => item.subject?.id === task2.id),
        Boolean,
        'Scenario 2: task approval in PM inbox',
      );
      expect(task2Req1.approvers).toEqual([users.memberB.id]);

      // PM rejects with reason -> in_progress + review metadata.
      await request('POST', `/approvals/${task2Req1.id}/reject`, 'memberB', {
        note: 'Add unit tests',
      });
      const rejectedTask2 = await eventually(
        () => request('GET', `/tasks/${task2.id}`, 'memberA'),
        (t: any) => t.status === 'in_progress',
        'Scenario 2: task returns to in_progress on reject',
      );
      expect(rejectedTask2.reviewedBy).toBe(users.memberB.id);
      expect(rejectedTask2.reviewNote).toBe('Add unit tests');
      expect(rejectedTask2.reviewedAt).toBeTruthy();

      // Resubmit -> clears review metadata, PM approves -> done + task.completed in activity log.
      const resubmittedTask2 = await request(
        'POST',
        `/tasks/${task2.id}/status`,
        'memberA',
        { status: 'in_review' },
      );
      expect(resubmittedTask2).not.toHaveProperty('reviewNote');

      const task2Req2 = await eventually(
        async () =>
          (
            await request('GET', '/approvals?subjectType=task', 'memberB')
          ).items.find(
            (item: any) =>
              item.subject?.id === task2.id && item.id !== task2Req1.id,
          ),
        Boolean,
        'Scenario 2: second round task approval in PM inbox',
      );
      await request('POST', `/approvals/${task2Req2.id}/approve`, 'memberB', {
        note: 'Verified',
      });
      const doneTask2 = await eventually(
        () => request('GET', `/tasks/${task2.id}`, 'memberA'),
        (t: any) => t.status === 'done',
        'Scenario 2: task transitions to done after PM approval',
      );
      expect(doneTask2.reviewedBy).toBe(users.memberB.id);
      expect(doneTask2.reviewNote).toBe('Verified');

      // Check real w-activity-log has task.completed entry for task2.
      const completedActivity = await eventually(
        async () =>
          (
            await request(
              'GET',
              `/projects/${project.id}/activities`,
              'memberA',
            )
          ).items.find(
            (entry: any) =>
              entry.type === 'task' &&
              entry.action === 'completed' &&
              entry.target?.id === task2.id,
          ),
        Boolean,
        'Scenario 2: task.completed recorded in w-activity-log',
      );
      expect(completedActivity.actor.id).toBe(users.memberB.id);
      expect(completedActivity.scope).toEqual({
        projectId: project.id,
        label: project.name,
      });

      // =====================================================================
      // Scenario 3: PM submits own task for review -> auto-approved -> done
      // immediately without entering pending inbox.
      // =====================================================================
      const task3 = await request(
        'POST',
        `/projects/${project.id}/tasks`,
        'memberB',
        { title: 'Scenario 3 PM Self Task', assigneeId: users.memberB.id },
        201,
      );
      await request('POST', `/tasks/${task3.id}/status`, 'memberB', {
        status: 'in_progress',
      });
      await request('POST', `/tasks/${task3.id}/status`, 'memberB', {
        status: 'in_review',
      });
      const doneTask3 = await eventually(
        () => request('GET', `/tasks/${task3.id}`, 'memberB'),
        (t: any) => t.status === 'done',
        'Scenario 3: PM task auto-approved to done',
      );
      expect(doneTask3.reviewedBy).toBe(users.memberB.id);
      const pmInboxAfterAuto = await request(
        'GET',
        '/approvals?subjectType=task',
        'memberB',
      );
      expect(
        pmInboxAfterAuto.items.some((item: any) => item.subject?.id === task3.id),
      ).toBe(false);

      // =====================================================================
      // Scenario 4 & Scenario 8: Block manual transitions out of in_review
      // (to done and to in_progress/todo) -> 409 APPROVAL_PENDING;
      // Block manual reopen out of done -> 409 INVALID_TRANSITION (even PM).
      // =====================================================================
      const task4 = await request(
        'POST',
        `/projects/${project.id}/tasks`,
        'memberA',
        { title: 'Scenario 4 & 8 Task', assigneeId: users.memberA.id },
        201,
      );
      await request('POST', `/tasks/${task4.id}/status`, 'memberA', {
        status: 'in_progress',
      });
      await request('POST', `/tasks/${task4.id}/status`, 'memberA', {
        status: 'in_review',
      });
      // Scenario 4: in_review -> done rejected for both member and PM.
      await request(
        'POST',
        `/tasks/${task4.id}/status`,
        'memberA',
        { status: 'done' },
        409,
        'APPROVAL_PENDING',
      );
      await request(
        'POST',
        `/tasks/${task4.id}/status`,
        'memberB',
        { status: 'done' },
        409,
        'APPROVAL_PENDING',
      );
      // Scenario 8a: in_review -> in_progress & todo rejected.
      await request(
        'POST',
        `/tasks/${task4.id}/status`,
        'memberA',
        { status: 'in_progress' },
        409,
        'APPROVAL_PENDING',
      );
      await request(
        'POST',
        `/tasks/${task4.id}/status`,
        'memberB',
        { status: 'todo' },
        409,
        'APPROVAL_PENDING',
      );
      // Scenario 8b: done -> in_progress/in_review/todo rejected even for PM.
      for (const target of ['in_progress', 'in_review', 'todo']) {
        await request(
          'POST',
          `/tasks/${task2.id}/status`,
          'memberB',
          { status: target },
          409,
          'INVALID_TRANSITION',
        );
      }

      // =====================================================================
      // Scenario 5: Change PM while task4 is in_review -> project.manager_changed
      // event + approval.reassign_approvers command reassigns pending approval;
      // old PM (memberB) loses inbox visibility & gets 404 on approve; new PM
      // (memberC) sees it and approves -> done.
      // =====================================================================
      const task4Req = await eventually(
        async () =>
          (
            await request('GET', '/approvals?subjectType=task', 'memberB')
          ).items.find((item: any) => item.subject?.id === task4.id),
        Boolean,
        'Scenario 5: task4 pending in old PM inbox before reassign',
      );

      await request('PUT', `/projects/${project.id}/manager`, 'senior', {
        userId: users.memberC.id,
      });

      await eventually(
        async () =>
          (
            await request('GET', '/approvals?subjectType=task', 'memberC')
          ).items.find((item: any) => item.id === task4Req.id),
        Boolean,
        'Scenario 5: task4 reassigned to new PM inbox',
      );
      const oldPmInbox = await request(
        'GET',
        '/approvals?subjectType=task',
        'memberB',
      );
      expect(
        oldPmInbox.items.some((item: any) => item.id === task4Req.id),
      ).toBe(false);
      await request(
        'POST',
        `/approvals/${task4Req.id}/approve`,
        'memberB',
        { note: 'Old PM should fail' },
        404,
        'APPROVAL_NOT_FOUND',
      );
      await request('POST', `/approvals/${task4Req.id}/approve`, 'memberC', {
        note: 'New PM approves',
      });
      const doneTask4 = await eventually(
        () => request('GET', `/tasks/${task4.id}`, 'memberC'),
        (t: any) => t.status === 'done',
        'Scenario 5: task4 completed by new PM',
      );
      expect(doneTask4.reviewedBy).toBe(users.memberC.id);

      // =====================================================================
      // Scenario 6: Removed timesheet approve/reject/reopen routes return 404
      // and do not exist in OpenAPI spec.
      // =====================================================================
      for (const action of ['approve', 'reject', 'reopen']) {
        await request(
          'POST',
          `/timesheets/${submittedTs.id}/${action}`,
          'senior',
          {},
          404,
        );
      }
      const openApiSpec = readFileSync(
        path.resolve(__dirname, '../../api-gateway/specs/identity/openapi.yml'),
        'utf8',
      );
      for (const action of ['approve', 'reject', 'reopen']) {
        expect(openApiSpec).not.toContain(`/timesheets/{timesheetId}/${action}`);
      }

      // =====================================================================
      // Scenario 7: Duplicate / post-change / old-round decision events on
      // RabbitMQ do not mutate data and are acked (0 in DLQ).
      // =====================================================================
      const outboxCol = connection.collection('event_outbox');
      const inboxCol = connection.collection('event_inbox');

      const approvalOutboxRow = await outboxCol.findOne({
        source: 'w-manage-approval',
        routingKey: 'approval_request.approved',
        'envelope.data.subject.id': task2.id,
      });
      expect(approvalOutboxRow).toBeTruthy();

      const task2BeforeReplay = await request(
        'GET',
        `/tasks/${task2.id}`,
        'memberA',
      );
      const task2CompletedCountBefore = await outboxCol.countDocuments({
        source: 'w-resource-management',
        routingKey: 'task.completed',
        'envelope.data.taskId': task2.id,
      });
      expect(task2CompletedCountBefore).toBe(1);

      const publishRawDecision = (
        action: 'approved' | 'rejected',
        envelope: Record<string, unknown>,
      ) => {
        const routingKey = `approval_request.${action}`;
        channel.publish(
          stack.exchange,
          routingKey,
          Buffer.from(
            JSON.stringify({ pattern: routingKey, data: envelope }),
            'utf8',
          ),
          {
            persistent: true,
            contentType: 'application/json',
            headers: {
              [EVENT_HEADER]: 1,
              [EVENT_VERSION_HEADER]: 1,
            },
          },
        );
      };

      // 7a. Duplicate delivery of the exact same approval_request.approved envelope.
      publishRawDecision('approved', approvalOutboxRow!.envelope);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(
        (await request('GET', `/tasks/${task2.id}`, 'memberA')).version,
      ).toBe(task2BeforeReplay.version);
      expect(
        await outboxCol.countDocuments({
          source: 'w-resource-management',
          routingKey: 'task.completed',
          'envelope.data.taskId': task2.id,
        }),
      ).toBe(1);

      // 7b. Late / old-round decision events (new eventId) arriving after task2 is done
      // and submittedTs is approved -> ignored and acked.
      const lateTaskRejectId = randomUUID();
      const lateTsRejectId = randomUUID();
      const unknownSubjectId = randomUUID();
      publishRawDecision('rejected', {
        id: lateTaskRejectId,
        type: 'approval_request',
        action: 'rejected',
        version: 1,
        source: 'w-manage-approval',
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        actor: { type: 'user', id: users.memberB.id },
        data: {
          requestId: task2Req1.id,
          subject: { type: 'task', id: task2.id },
          decidedBy: users.memberB.id,
          note: 'Stale old-round reject',
        },
      });
      publishRawDecision('rejected', {
        id: lateTsRejectId,
        type: 'approval_request',
        action: 'rejected',
        version: 1,
        source: 'w-manage-approval',
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        actor: { type: 'user', id: users.senior.id },
        data: {
          requestId: tsReq1.id,
          subject: { type: 'timesheet', id: submittedTs.id },
          decidedBy: users.senior.id,
          note: 'Stale timesheet reject',
        },
      });
      publishRawDecision('approved', {
        id: unknownSubjectId,
        type: 'approval_request',
        action: 'approved',
        version: 1,
        source: 'w-manage-approval',
        occurredAt: new Date().toISOString(),
        correlationId: randomUUID(),
        actor: { type: 'user', id: users.senior.id },
        data: {
          requestId: randomUUID(),
          subject: { type: 'unknown_entity', id: randomUUID() },
          decidedBy: users.senior.id,
        },
      });

      for (const id of [lateTaskRejectId, lateTsRejectId, unknownSubjectId]) {
        await eventually(
          () =>
            inboxCol.findOne({ _id: `w-resource-management:${id}` as any }),
          Boolean,
          `Scenario 7: inbox recorded ignored event ${id}`,
        );
      }

      expect(
        await request('GET', `/tasks/${task2.id}`, 'memberA'),
      ).toMatchObject({
        status: 'done',
        version: task2BeforeReplay.version,
        reviewNote: 'Verified',
      });
      expect(
        await request('GET', `/timesheets/${submittedTs.id}`, 'senior'),
      ).toMatchObject({
        status: 'approved',
        version: approvedTs.version,
        reviewNote: 'All good',
      });

      // Verify event + command separation in outbox and activity-log ingestion.
      const createCmdCount = await outboxCol.countDocuments({
        source: 'w-resource-management',
        kind: 'command',
        destination: stack.approvalQueue,
        'envelope.pattern': 'approval.create_request',
        status: 'published',
      });
      expect(createCmdCount).toBeGreaterThanOrEqual(5);
      expect(
        await outboxCol.countDocuments({
          source: 'w-resource-management',
          kind: 'command',
          destination: stack.approvalQueue,
          'envelope.pattern': 'approval.reassign_approvers',
          status: 'published',
        }),
      ).toBe(1);

      const flowEvents = await outboxCol
        .find({
          source: 'w-resource-management',
          routingKey: {
            $in: [
              'timesheet.submitted',
              'task.review_requested',
              'project.manager_changed',
            ],
          },
        })
        .toArray();
      expect(flowEvents.length).toBeGreaterThanOrEqual(6);
      for (const evtRow of flowEvents) {
        expect(evtRow.status).toBe('published');
        expect(evtRow.envelope).not.toHaveProperty('approval');
      }

      await eventually(
        async () =>
          (
            await request(
              'GET',
              '/activities?type=timesheet&action=submitted',
              'admin',
            )
          ).items.some((entry: any) => entry.target?.id === submittedTs.id),
        Boolean,
        'timesheet.submitted recorded in w-activity-log',
      );
      await eventually(
        async () => {
          const items = (
            await request('GET', `/projects/${project.id}/activities`, 'memberA')
          ).items;
          return (
            items.some(
              (entry: any) =>
                entry.type === 'task' &&
                entry.action === 'review_requested' &&
                entry.target?.id === task2.id,
            ) &&
            items.some(
              (entry: any) =>
                entry.type === 'project' &&
                entry.action === 'manager_changed' &&
                entry.target?.id === project.id,
            )
          );
        },
        Boolean,
        'task.review_requested and project.manager_changed recorded in w-activity-log',
      );

      expect(
        (await channel.checkQueue(stack.resourceQueue)).messageCount,
      ).toBe(0);
      expect(
        (await channel.checkQueue(`${stack.resourceQueue}.dlq`)).messageCount,
      ).toBe(0);
    } finally {
      try {
        await channel?.close();
      } catch {
        /* ignore */
      }
      try {
        await broker?.close();
      } catch {
        /* ignore */
      }
      try {
        await connection?.close();
      } catch {
        /* ignore */
      }
      await stack.close();
    }
  }, 180_000);

  it('queues approval commands in resource outbox (unroutable, retried) while w-manage-approval is down, keeps publishing events, and completes flows once w-manage-approval starts', async () => {
    const stack = await startResourceStack({
      withApproval: false,
      withActivityLog: true,
    });
    let connection: Connection | undefined;
    let broker: any;
    let channel: any;
    try {
      const { request, users } = stack;
      connection = await createConnection(stack.mongoUri).asPromise();
      broker = await amqp.connect(stack.rabbitUri);
      channel = await broker.createChannel();
      const outboxCol = connection.collection('event_outbox');

      await request('GET', '/me', 'memberA');

      const project = await request(
        'POST',
        '/projects',
        'senior',
        {
          key: 'EC5',
          name: 'Approval Down Recovery',
          managerId: users.memberB.id,
        },
        201,
      );
      await request(
        'POST',
        `/projects/${project.id}/members`,
        'memberB',
        { userId: users.memberA.id },
        201,
      );
      const task = await request(
        'POST',
        `/projects/${project.id}/tasks`,
        'memberA',
        { title: 'Approval Down Task', assigneeId: users.memberA.id },
        201,
      );
      await request('POST', `/tasks/${task.id}/status`, 'memberA', {
        status: 'in_progress',
      });

      const tsRequestId = randomUUID();
      const submittedTs = await request(
        'POST',
        '/me/timesheets/2026-12-07/submit',
        'memberA',
        undefined,
        200,
        undefined,
        { 'x-request-id': tsRequestId },
      );
      expect(submittedTs.status).toBe('submitted');

      const taskRequestId = randomUUID();
      const reviewTask = await request(
        'POST',
        `/tasks/${task.id}/status`,
        'memberA',
        { status: 'in_review' },
        200,
        undefined,
        { 'x-request-id': taskRequestId },
      );
      expect(reviewTask.status).toBe('in_review');

      // While w-manage-approval is down, events keep publishing and reaching activity-log.
      await eventually(
        async () => {
          const tsEvent = await outboxCol.findOne({
            source: 'w-resource-management',
            routingKey: 'timesheet.submitted',
            'envelope.correlationId': tsRequestId,
          });
          const taskEvent = await outboxCol.findOne({
            source: 'w-resource-management',
            routingKey: 'task.review_requested',
            'envelope.correlationId': taskRequestId,
          });
          return (
            tsEvent?.status === 'published' &&
            tsEvent.publishedAt != null &&
            taskEvent?.status === 'published' &&
            taskEvent.publishedAt != null
          );
        },
        Boolean,
        'timesheet.submitted and task.review_requested events published while approval is down',
      );

      await eventually(
        async () => {
          const globalItems = (
            await request(
              'GET',
              '/activities?type=timesheet&action=submitted',
              'admin',
            )
          ).items;
          const projectItems = (
            await request(
              'GET',
              `/projects/${project.id}/activities`,
              'memberA',
            )
          ).items;
          return (
            globalItems.some(
              (entry: any) => entry.target?.id === submittedTs.id,
            ) &&
            projectItems.some(
              (entry: any) =>
                entry.type === 'task' &&
                entry.action === 'review_requested' &&
                entry.target?.id === task.id,
            )
          );
        },
        Boolean,
        'activity-log records events while approval is down',
      );

      // Head command stays pending in resource outbox as unroutable and is retried.
      const headCmd = await eventually(
        async () => {
          const doc = await outboxCol.findOne({
            source: 'w-resource-management',
            kind: 'command',
            destination: stack.approvalQueue,
            'envelope.correlationId': tsRequestId,
          });
          return doc && doc.attempts >= 2 ? doc : null;
        },
        Boolean,
        'head approval.create_request command retried as unroutable in outbox',
      );
      expect(headCmd!.status).toBe('pending');
      expect(headCmd!.attempts).toBeGreaterThanOrEqual(2);
      expect(headCmd!.lastError).toMatchObject({
        name: 'UnroutableCommandError',
        code: 'UNROUTABLE',
        category: 'unroutable',
      });

      const secondCmd = await outboxCol.findOne({
        source: 'w-resource-management',
        kind: 'command',
        destination: stack.approvalQueue,
        'envelope.correlationId': taskRequestId,
      });
      expect(secondCmd).toBeTruthy();
      expect(secondCmd!.status).toBe('pending');

      // Start w-manage-approval -> outbox delivers queued commands and flows complete.
      await stack.startApproval();

      await eventually(
        async () => {
          const [c1, c2] = await Promise.all([
            outboxCol.findOne({
              source: 'w-resource-management',
              kind: 'command',
              'envelope.correlationId': tsRequestId,
            }),
            outboxCol.findOne({
              source: 'w-resource-management',
              kind: 'command',
              'envelope.correlationId': taskRequestId,
            }),
          ]);
          return (
            c1?.status === 'published' &&
            c1.lastError === null &&
            c1.publishedAt != null &&
            c2?.status === 'published' &&
            c2.lastError === null &&
            c2.publishedAt != null
          );
        },
        Boolean,
        'queued approval commands published after w-manage-approval starts',
        30_000,
      );

      const tsReq = await eventually(
        async () =>
          (
            await request(
              'GET',
              '/approvals?subjectType=timesheet',
              'senior',
            )
          ).items.find((item: any) => item.subject?.id === submittedTs.id),
        Boolean,
        'timesheet approval request created after recovery',
        30_000,
      );
      expect(tsReq.approvers).toEqual([]);

      const taskReq = await eventually(
        async () =>
          (
            await request('GET', '/approvals?subjectType=task', 'memberB')
          ).items.find((item: any) => item.subject?.id === task.id),
        Boolean,
        'task approval request created after recovery',
        30_000,
      );
      expect(taskReq.approvers).toEqual([users.memberB.id]);

      await request('POST', `/approvals/${tsReq.id}/approve`, 'senior', {
        note: 'Approved after recovery',
      });
      const approvedTs = await eventually(
        () => request('GET', `/timesheets/${submittedTs.id}`, 'senior'),
        (sheet: any) => sheet.status === 'approved',
        'timesheet transitions to approved after recovery',
      );
      expect(approvedTs.reviewedBy).toBe(users.senior.id);

      await request('POST', `/approvals/${taskReq.id}/approve`, 'memberB', {
        note: 'Task approved after recovery',
      });
      const doneTask = await eventually(
        () => request('GET', `/tasks/${task.id}`, 'memberA'),
        (current: any) => current.status === 'done',
        'task transitions to done after recovery',
      );
      expect(doneTask.reviewedBy).toBe(users.memberB.id);

      await eventually(
        async () =>
          (
            await request(
              'GET',
              `/projects/${project.id}/activities`,
              'memberA',
            )
          ).items.some(
            (entry: any) =>
              entry.type === 'task' &&
              entry.action === 'completed' &&
              entry.target?.id === task.id,
          ),
        Boolean,
        'task.completed recorded in activity-log after recovery',
      );

      expect(
        (await channel.checkQueue(`${stack.resourceQueue}.dlq`)).messageCount,
      ).toBe(0);
      expect(
        (await channel.checkQueue(`${stack.approvalQueue}.dlq`)).messageCount,
      ).toBe(0);
    } finally {
      try {
        await channel?.close();
      } catch {
        /* ignore */
      }
      try {
        await broker?.close();
      } catch {
        /* ignore */
      }
      try {
        await connection?.close();
      } catch {
        /* ignore */
      }
      await stack.close();
    }
  }, 180_000);
});
