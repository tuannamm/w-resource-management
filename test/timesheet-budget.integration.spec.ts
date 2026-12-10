import { TimeEntry } from '../src/domain/time-tracking/time-tracking';
import { BudgetReservation } from '../src/domain/time-tracking/time-tracking';
import { Timesheet } from '../src/domain/time-tracking/time-tracking';
import { Project } from '../src/domain/project/project';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  createServer as createHttpServer,
  type Server as HttpServer,
} from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { NestFactory } from '@nestjs/core';
import { createConnection, type Connection } from 'mongoose';
import { assertIndexedList, UnitOfWork } from '@lib-infrastructure/database';
import { allowNonSeniorManagerChecker } from '../src/application/ports/authorization.ports';
import { AppModule } from '../src/app.module';
import { ApplyApprovalDecisionHandler } from '../src/application/commands/apply-approval-decision.handler';
import { FakeApprovalStatus } from '../src/application/time-tracking/fakes.spec';
import { makeHandlers } from '../src/application/time-tracking/handler-fixture';
import {
  CreateTimeEntryCommand,
  DeleteTimeEntryCommand,
  ReserveBudgetCommand,
  ReviewAddEntryCommand,
  ReviewDeleteEntryCommand,
  ReviewUpdateEntryCommand,
  SubmitTimesheetCommand,
  UpdateTimeEntryCommand,
} from '../src/application/time-tracking/time-tracking.commands';
import {
  GetBudgetImpactQuery,
  GetTimesheetQuery,
  ListProjectTimesheetsQuery,
} from '../src/application/time-tracking/time-tracking.queries';
import { sheetMinutes } from '../src/application/time-tracking/review-command.handlers';
import {
  timeEntryListSpec,
  timesheetListSpec,
} from '../src/bootstrap/list-specs';
import { MongoProjectRepository } from '../src/infrastructure/persistence/mongoose/project.repository';
import { MongoTaskRepository } from '../src/infrastructure/persistence/mongoose/task.repository';
import { MongooseBudgetRepository } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-budget.repository';
import { MongooseProjectFactsAdapter } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-project-facts.adapter';
import { MongooseTimeTrackingRepository } from '../src/infrastructure/persistence/mongoose/time-tracking/mongoose-time-tracking.repository';

const WEEK = '2026-11-30';
const perms = (...p: string[]) => new Set(p);
const pm = { userId: randomUUID(), permissions: perms() };
const member = { userId: randomUUID(), permissions: perms() };
const sm = { userId: randomUUID(), permissions: perms('approvals:decide') };
const sm2 = { userId: randomUUID(), permissions: perms('approvals:decide') };
const NOW = new Date('2026-12-01T10:00:00Z');

describe('timesheet + budget on real Mongo (replica set)', () => {
  let connection: Connection;
  let uow: UnitOfWork;
  let repo: MongooseTimeTrackingRepository;
  let budget: MongooseBudgetRepository;
  let projects: MongoProjectRepository;
  let tasks: MongoTaskRepository;
  let handlers: ReturnType<typeof makeHandlers>;
  let apply: ApplyApprovalDecisionHandler;
  let approvalStatus: FakeApprovalStatus;
  let warnings: string[];
  let now = NOW;
  const clock = { now: () => now, today: () => '2026-12-01' };
  const db = () => connection.db!;

  async function seedProject(budgetMinutes?: number) {
    const id = randomUUID();
    const taskId = randomUUID();
    const iso = NOW.toISOString();
    await projects.create(
      Project.reconstitute({
        id,
        key: `K${id
          .slice(0, 6)
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, 'X')}`,
        name: 'Budgeted',
        status: 'active',
        managerId: pm.userId,
        managerAssignedBy: pm.userId,
        managerAssignedAt: iso,
        members: [{ userId: member.userId, addedBy: pm.userId, addedAt: iso }],
        ...(budgetMinutes !== undefined
          ? Project.reconstitute({ budgetMinutes })
          : Project.reconstitute({})),
        consumedMinutes: 0,
        reservedMinutes: 0,
        approvalRevision: 0,
        createdBy: pm.userId,
        createdAt: iso,
        updatedAt: iso,
        version: 1,
        deletedAt: null,
      }) as Project,
    );
    await db()
      .collection('project_list_view')
      .insertOne({
        _id: id,
        budgetMinutes: budgetMinutes ?? null,
        consumedMinutes: 0,
        reservedMinutes: 0,
      } as never);
    await db()
      .collection('tasks')
      .insertOne({
        _id: taskId,
        projectId: id,
        status: 'todo',
        deletedAt: null,
      } as never);
    return { projectId: id, taskId };
  }
  const log = (
    p: { projectId: string; taskId: string },
    minutes: number,
    date = WEEK,
    actor = member,
  ) =>
    handlers.create.execute(
      new CreateTimeEntryCommand(actor, {
        projectId: p.projectId,
        taskId: p.taskId,
        workDate: date,
        durationMinutes: minutes,
      }),
    );
  const submit = (p: { projectId: string }, week = WEEK) =>
    handlers.submit.execute(new SubmitTimesheetCommand(pm, p.projectId, week));
  const reserve = (requestId: string, timesheetId: string, by = sm) =>
    handlers.reserve.execute(
      new ReserveBudgetCommand(requestId, timesheetId, by.userId),
    );
  const project = async (id: string) =>
    (await db()
      .collection('projects')
      .findOne({ _id: id as never }))!;
  const view = async (id: string) =>
    (await db()
      .collection('project_list_view')
      .findOne({ _id: id as never }))!;

  beforeAll(async () => {
    connection = await createConnection(process.env.TIME_TRACKING_MONGO_URI!, {
      dbName: `bt1_${randomUUID()}`,
      autoIndex: false, // same as DatabaseModule
    }).asPromise();
    uow = new UnitOfWork(connection);
    repo = new MongooseTimeTrackingRepository(connection, uow);
    budget = new MongooseBudgetRepository(connection, uow);
    projects = new MongoProjectRepository(connection, uow);
    tasks = new MongoTaskRepository(connection, uow);
    await Promise.all([
      repo.ensureIndexes(),
      budget.ensureIndexes(),
      projects.ensureIndexes(),
      tasks.ensureIndexes(),
    ]);
    approvalStatus = new FakeApprovalStatus();
    warnings = [];
    handlers = makeHandlers(
      repo,
      new MongooseProjectFactsAdapter(connection),
      clock,
      { next: randomUUID },
      budget,
      {
        uow,
        revisions: projects,
        approvalStatus,
        logger: { warn: (msg) => warnings.push(msg) },
      },
    );
    apply = new ApplyApprovalDecisionHandler(
      projects,
      tasks,
      { now: () => now.toISOString() },
      { publish: () => undefined },
      repo,
      clock,
      undefined,
      undefined,
      budget,
      { warn: (msg) => warnings.push(msg) },
    );
  }, 60_000);
  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });
  beforeEach(async () => {
    now = NOW;
    approvalStatus.defaultStatus = 'rejected';
    approvalStatus.statuses.clear();
    approvalStatus.failWith = undefined;
    warnings.length = 0;
    for (const name of [
      'projects',
      'tasks',
      'time_entries',
      'timesheets',
      'budget_reservations',
      'project_list_view',
    ])
      await db().collection(name).deleteMany({});
  });

  describe('entries', () => {
    it('persists, is idempotent per key, enforces 15-minute steps and indexes', async () => {
      const p = await seedProject();
      const input = {
        projectId: p.projectId,
        taskId: p.taskId,
        workDate: WEEK,
        durationMinutes: 45,
      };
      const first = await handlers.create.execute(
        new CreateTimeEntryCommand(member, input, 'k1'),
      );
      expect(
        await handlers.create.execute(
          new CreateTimeEntryCommand(member, input, 'k1'),
        ),
      ).toEqual(first);
      expect(
        await db()
          .collection('time_entries')
          .countDocuments({ projectId: p.projectId }),
      ).toBe(1);
      await expect(log(p, 50)).rejects.toMatchObject({
        code: 'INVALID_DURATION',
      });
      const indexes = await db().collection('timesheets').indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: { projectId: 1, weekStart: 1 },
            unique: true,
          }),
        ]),
      );
    });
    it('requires a task of the same project', async () => {
      const a = await seedProject();
      const b = await seedProject();
      await expect(
        log({ projectId: a.projectId, taskId: b.taskId }, 15),
      ).rejects.toMatchObject({ code: 'TASK_PROJECT_MISMATCH' });
    });
    it('checks project membership', async () => {
      const p = await seedProject();
      await expect(
        log(p, 15, WEEK, { userId: randomUUID(), permissions: perms() }),
      ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });
    });
    it('locks the week for members once submitted, unlocks it after a rejection', async () => {
      const p = await seedProject();
      const entry = await log(p, 60);
      const sheet = await submit(p);
      for (const action of [
        () => log(p, 15),
        () =>
          handlers.update.execute(
            new UpdateTimeEntryCommand(member, entry.id, {
              durationMinutes: 30,
            }),
          ),
        () =>
          handlers.delete.execute(new DeleteTimeEntryCommand(member, entry.id)),
      ])
        await expect(action()).rejects.toMatchObject({
          code: 'TIMESHEET_LOCKED',
        });
      await uow.run(() =>
        apply.execute({
          decision: 'rejected',
          requestId: randomUUID(),
          subject: { type: 'timesheet', id: sheet.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );
      expect(
        await handlers.update.execute(
          new UpdateTimeEntryCommand(member, entry.id, { durationMinutes: 30 }),
        ),
      ).toMatchObject({ durationMinutes: 30 });
      expect(await submit(p)).toMatchObject({ id: sheet.id, version: 3 });
    });
    it('keeps one timesheet per project and week under concurrent submits', async () => {
      const p = await seedProject();
      await log(p, 60);
      const results = await Promise.allSettled([
        submit(p),
        submit(p),
        submit(p),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        await db()
          .collection('timesheets')
          .countDocuments({ projectId: p.projectId, weekStart: WEEK }),
      ).toBe(1);
    });
  });

  describe('SM review edits', () => {
    it('stores previous values, soft-deletes and returns the budget impact each time', async () => {
      const p = await seedProject(600);
      const mine = await log(p, 60);
      const sheet = await submit(p);
      const added = await handlers.reviewAdd.execute(
        new ReviewAddEntryCommand(sm, sheet.id!, {
          taskId: p.taskId,
          workDate: '2026-12-01',
          durationMinutes: 30,
        }),
      );
      expect(added.entry).toMatchObject({ userId: sm.userId });
      expect(added.budgetImpact).toMatchObject({
        requestedMinutes: 90,
        budgetMinutes: 600,
        exceedsBudget: false,
      });
      const updated = await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheet.id!, mine.id, {
          durationMinutes: 600,
        }),
      );
      expect(updated.budgetImpact).toMatchObject({
        requestedMinutes: 630,
        shortfallMinutes: 30,
        exceedsBudget: true,
      });
      const deleted = await handlers.reviewDelete.execute(
        new ReviewDeleteEntryCommand(sm, sheet.id!, mine.id),
      );
      expect(deleted.budgetImpact.requestedMinutes).toBe(30);
      const stored = await db()
        .collection('time_entries')
        .findOne({ _id: mine.id as never });
      expect(stored).toMatchObject({
        deletedBy: sm.userId,
        userId: member.userId,
      });
      expect(stored).toMatchObject({
        editedBySm: true,
        original: { durationMinutes: 60 },
      });
      const detail = (await handlers.get.execute(
        new GetTimesheetQuery(sm, sheet.id!),
      )) as { totalMinutes: number; entries: unknown[] };
      expect(detail.totalMinutes).toBe(30);
      expect(detail.entries).toHaveLength(2);
      expect(
        await handlers.impact.execute(new GetBudgetImpactQuery(sm, sheet.id!)),
      ).toMatchObject({ requestedMinutes: 30 });
      // soft-deleted rows disappear from member views
      expect(await repo.entry(mine.id)).toBeNull();
    });
    it('is limited to reviewers outside the project, on submitted sheets', async () => {
      const p = await seedProject();
      await log(p, 60);
      const sheet = await submit(p);
      const add = (actor: typeof sm) =>
        handlers.reviewAdd.execute(
          new ReviewAddEntryCommand(actor, sheet.id!, {
            taskId: p.taskId,
            workDate: WEEK,
            durationMinutes: 15,
          }),
        );
      await expect(add(member)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        add({ userId: member.userId, permissions: perms('approvals:decide') }),
      ).rejects.toMatchObject({ code: 'REVIEWER_IS_PARTICIPANT' });
      await expect(
        add({ userId: pm.userId, permissions: perms('approvals:decide') }),
      ).rejects.toMatchObject({ code: 'REVIEWER_IS_PARTICIPANT' });
      await uow.run(() =>
        apply.execute({
          decision: 'rejected',
          requestId: randomUUID(),
          subject: { type: 'timesheet', id: sheet.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );
      await expect(add(sm)).rejects.toMatchObject({
        code: 'TIMESHEET_NOT_SUBMITTED',
      });
    });
    it('after a rejection only the SM can edit SM-added rows (next review round)', async () => {
      const p = await seedProject();
      await log(p, 60);
      const sheet = await submit(p);
      const added = await handlers.reviewAdd.execute(
        new ReviewAddEntryCommand(sm, sheet.id!, {
          taskId: p.taskId,
          workDate: WEEK,
          durationMinutes: 15,
        }),
      );
      await uow.run(() =>
        apply.execute({
          decision: 'rejected',
          requestId: randomUUID(),
          subject: { type: 'timesheet', id: sheet.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );
      await expect(
        handlers.update.execute(
          new UpdateTimeEntryCommand(member, added.entry.id, { note: 'mine' }),
        ),
      ).rejects.toMatchObject({ code: 'TIME_ENTRY_NOT_FOUND' });
      await submit(p);
      expect(
        (
          await handlers.reviewUpdate.execute(
            new ReviewUpdateEntryCommand(sm, sheet.id!, added.entry.id, {
              durationMinutes: 45,
            }),
          )
        ).entry,
      ).toMatchObject({ durationMinutes: 45 });
    });
  });

  describe('reserveBudget', () => {
    it('holds minutes atomically, idempotent per request, mirrored to the list view', async () => {
      const p = await seedProject(600);
      await log(p, 120);
      const sheet = await submit(p);
      expect(await reserve('r1', sheet.id!)).toEqual({ allowed: true });
      expect(await reserve('r1', sheet.id!)).toEqual({ allowed: true });
      expect(await project(p.projectId)).toMatchObject({
        reservedMinutes: 120,
        consumedMinutes: 0,
      });
      expect(await view(p.projectId)).toMatchObject({
        reservedMinutes: 120,
        consumedMinutes: 0,
      });
      expect(
        await db()
          .collection('budget_reservations')
          .findOne({ _id: 'r1' as never }),
      ).toMatchObject({ status: 'held', minutes: 120, timesheetId: sheet.id });
      expect(
        (await db()
          .collection('timesheets')
          .findOne({ _id: sheet.id as never }))!.reservationRequestId,
      ).toBe('r1');
    });
    it('refuses over budget with exact numbers and rolls the attach back', async () => {
      const p = await seedProject(100);
      await log(p, 120);
      const sheet = await submit(p);
      expect(await reserve('r1', sheet.id!)).toEqual({
        allowed: false,
        reason: 'BUDGET_EXCEEDED',
        details: {
          projectId: p.projectId,
          budgetMinutes: 100,
          consumedMinutes: 0,
          reservedMinutes: 0,
          requestedMinutes: 120,
          shortfallMinutes: 20,
        },
      });
      expect(
        await db()
          .collection('budget_reservations')
          .countDocuments({ timesheetId: sheet.id }),
      ).toBe(0);
      expect(
        (await db()
          .collection('timesheets')
          .findOne({ _id: sheet.id as never }))!.reservationRequestId,
      ).toBeUndefined();
      // an SM may now fix the sheet and approve
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(
          sm,
          sheet.id!,
          (
            await repo.entries({ projectId: p.projectId, from: WEEK, to: WEEK })
          )[0]!.id,
          { durationMinutes: 90 },
        ),
      );
      expect(await reserve('r2', sheet.id!)).toEqual({ allowed: true });
    });
    it('without a budget always allows but still records the hold', async () => {
      const p = await seedProject();
      await log(p, 1440);
      const sheet = await submit(p);
      expect(await reserve('nb', sheet.id!)).toEqual({ allowed: true });
      expect(await project(p.projectId)).toMatchObject({
        reservedMinutes: 1440,
      });
    });
    it('never exceeds the budget when many SMs approve different timesheets at once', async () => {
      const p = await seedProject(300); // room for exactly two 120-minute sheets
      const sheets: string[] = [];
      for (let w = 0; w < 6; w++) {
        const date = `2026-${w < 2 ? '11' : '10'}-${['02', '09', '05', '12', '19', '26'][w]}`;
        // use a different Monday per sheet
        const monday = [
          '2026-11-02',
          '2026-11-09',
          '2026-11-16',
          '2026-11-23',
          '2026-10-26',
          '2026-10-19',
        ][w];
        void date;
        await log(p, 120, monday);
        sheets.push((await submit(p, monday)).id!);
      }
      const results = await Promise.all(
        sheets.map((id, i) => reserve(`race-${i}`, id, i % 2 ? sm : sm2)),
      );
      const allowed = results.filter((r) => r.allowed);
      expect(allowed).toHaveLength(2);
      expect(
        results.filter((r) => r.reason === 'BUDGET_EXCEEDED'),
      ).toHaveLength(4);
      const row = await project(p.projectId);
      expect(row.reservedMinutes).toBe(240);
      expect(row.reservedMinutes + row.consumedMinutes).toBeLessThanOrEqual(
        300,
      );
      expect(
        await db()
          .collection('budget_reservations')
          .countDocuments({ projectId: p.projectId, status: 'held' }),
      ).toBe(2);
      expect((await view(p.projectId)).reservedMinutes).toBe(240);
    }, 60_000);
    it('holds once when two SMs race on the same approval request', async () => {
      const p = await seedProject(600);
      await log(p, 120);
      const sheet = await submit(p);
      const results = await Promise.all([
        reserve('same', sheet.id!, sm),
        reserve('same', sheet.id!, sm2),
        reserve('same', sheet.id!, sm),
      ]);
      expect(results).toEqual([
        { allowed: true },
        { allowed: true },
        { allowed: true },
      ]);
      expect(await project(p.projectId)).toMatchObject({
        reservedMinutes: 120,
      });
      expect(
        await db()
          .collection('budget_reservations')
          .countDocuments({ _id: 'same' as never }),
      ).toBe(1);
    });
    it('serialises an SM edit against a concurrent reservation: the hold always equals the sheet', async () => {
      for (let round = 0; round < 8; round++) {
        const p = await seedProject(10_000);
        const entry = await log(p, 60);
        const sheet = await submit(p);
        const [edit, held] = await Promise.allSettled([
          handlers.reviewUpdate.execute(
            new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
              durationMinutes: 90,
            }),
          ),
          reserve(`edit-race-${round}`, sheet.id!, sm2),
        ]);
        expect(held.status).toBe('fulfilled');
        const reservation = await budget.reservation(`edit-race-${round}`);
        if (reservation) {
          const total = await uow.run(() =>
            sheetMinutes(
              repo,
              Timesheet.reconstitute({
                projectId: p.projectId,
                weekStart: WEEK,
              }),
            ),
          );
          expect(reservation.minutes).toBe(total);
          if (edit.status === 'rejected')
            expect(edit.reason).toMatchObject({ code: 'BUDGET_RESERVED' });
        }
      }
    }, 60_000);
    it('answers NOT_FOUND and TIMESHEET_NOT_SUBMITTED', async () => {
      expect(await reserve('x', randomUUID())).toEqual({
        allowed: false,
        reason: 'NOT_FOUND',
      });
      const p = await seedProject(600);
      await log(p, 15);
      const sheet = await submit(p);
      await uow.run(() =>
        apply.execute({
          decision: 'rejected',
          requestId: randomUUID(),
          subject: { type: 'timesheet', id: sheet.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );
      expect(await reserve('y', sheet.id!)).toEqual({
        allowed: false,
        reason: 'TIMESHEET_NOT_SUBMITTED',
      });
    });
  });

  describe('approval outcome', () => {
    it('approved: reserved -> consumed in one transaction, sheet approved, view synced', async () => {
      const p = await seedProject(600);
      await log(p, 120);
      const sheet = await submit(p);
      await reserve('a1', sheet.id!);
      expect(
        await uow.run(() =>
          apply.execute({
            decision: 'approved',
            requestId: 'a1',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        ),
      ).toBe('applied');
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 120,
        reservedMinutes: 0,
      });
      expect(await view(p.projectId)).toMatchObject({
        consumedMinutes: 120,
        reservedMinutes: 0,
      });
      expect(
        await db()
          .collection('budget_reservations')
          .findOne({ _id: 'a1' as never }),
      ).toMatchObject({ status: 'committed' });
      const row = await db()
        .collection('timesheets')
        .findOne({ _id: sheet.id as never });
      expect(row).toMatchObject({ status: 'approved', reviewedBy: sm.userId });
      expect(row!.reservationRequestId).toBeUndefined();
      // redelivery changes nothing
      expect(
        await uow.run(() =>
          apply.execute({
            decision: 'approved',
            requestId: 'a1',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        ),
      ).toBe('ignored');
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 120,
      });
    });
    it('rolls the commit back with the transaction when the sheet save fails', async () => {
      const p = await seedProject(600);
      await log(p, 60);
      const sheet = await submit(p);
      await reserve('rb', sheet.id!);
      await expect(
        uow.run(async () => {
          await apply.execute({
            decision: 'approved',
            requestId: 'rb',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          });
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 0,
        reservedMinutes: 60,
      });
      expect((await budget.reservation('rb'))!.status).toBe('held');
    });
    it('rejected: the hold (if any) is returned and the sheet goes back to the PM', async () => {
      const p = await seedProject(600);
      await log(p, 60);
      const sheet = await submit(p);
      await reserve('rj', sheet.id!);
      await uow.run(() =>
        apply.execute({
          decision: 'rejected',
          requestId: 'rj',
          subject: { type: 'timesheet', id: sheet.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
          note: 'fix',
        }),
      );
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 0,
        reservedMinutes: 0,
      });
      expect((await budget.reservation('rj'))!.status).toBe('released');
      expect(
        await db()
          .collection('timesheets')
          .findOne({ _id: sheet.id as never }),
      ).toMatchObject({ status: 'rejected', reviewNote: 'fix' });
    });
    it('approved without a hold still records the hours (check not configured)', async () => {
      const p = await seedProject(600);
      await log(p, 75);
      const sheet = await submit(p);
      await uow.run(() =>
        apply.execute({
          decision: 'approved',
          requestId: 'nohold',
          subject: { type: 'timesheet', id: sheet.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );
      expect(await project(p.projectId)).toMatchObject({ consumedMinutes: 75 });
      expect((await budget.reservation('nohold'))!.status).toBe('committed');
    });
    it('later reservations see approved hours as consumed', async () => {
      const p = await seedProject(200);
      await log(p, 120, '2026-11-23');
      const first = await submit(p, '2026-11-23');
      await reserve('c1', first.id!);
      await uow.run(() =>
        apply.execute({
          decision: 'approved',
          requestId: 'c1',
          subject: { type: 'timesheet', id: first.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );
      await log(p, 120, WEEK);
      const second = await submit(p, WEEK);
      expect(await reserve('c2', second.id!)).toMatchObject({
        allowed: false,
        reason: 'BUDGET_EXCEEDED',
        details: {
          consumedMinutes: 120,
          reservedMinutes: 0,
          shortfallMinutes: 40,
        },
      });
    });
  });

  describe('expiry', () => {
    it.each([
      [60, 'not_found'],
      [30, 'not_found'],
      [60, 'rejected'],
      [30, 'rejected'],
    ] as const)(
      'recovers an expired nonpositive guard at %i minutes on %s',
      async (minutes, status) => {
        const p = await seedProject(300);
        const entry = await log(p, 60);
        const sheet = await submit(p);
        const decide = (requestId: string) =>
          uow.run(() =>
            apply.execute({
              decision: 'approved',
              requestId,
              subject: { type: 'timesheet', id: sheet.id! },
              decidedBy: sm.userId,
              occurredAt: now.toISOString(),
            }),
          );
        await reserve('guard-base', sheet.id!);
        await decide('guard-base');
        await handlers.submit.execute(
          new SubmitTimesheetCommand(pm, p.projectId, WEEK, true),
        );
        await handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
            durationMinutes: minutes,
          }),
        );
        await repo.attachApprovalRequest(sheet.id!, 'guard-round');
        expect(await reserve('guard-round', sheet.id!)).toEqual({
          allowed: true,
        });
        const guard = await budget.reservation('guard-round');
        expect(guard).toMatchObject(
          BudgetReservation.reconstitute({
            requestId: 'guard-round',
            timesheetId: sheet.id!,
            projectId: p.projectId,
            status: 'guarded',
            minutes: 0,
            createdAt: NOW,
            expiresAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
          }),
        );
        const lookup = jest.spyOn(approvalStatus, 'status');
        try {
          expect(await handlers.release.execute()).toBe(0);
          expect(lookup).not.toHaveBeenCalled();
          now = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
          expect(await reserve('guard-round', sheet.id!)).toEqual({
            allowed: true,
          });
          expect(
            (await budget.reservation('guard-round'))?.toSnapshot(),
          ).toEqual(guard?.toSnapshot());
          expect(await reserve('wrong-round', sheet.id!)).toMatchObject({
            allowed: false,
          });

          approvalStatus.statuses.set('guard-round', 'pending');
          expect(await handlers.release.execute()).toBe(0);
          expect(lookup).toHaveBeenCalledWith('guard-round');
          expect(await repo.sheet(sheet.id!)).toMatchObject({
            reservationRequestId: 'guard-round',
          });
          approvalStatus.failWith = new Error(
            'approval status RPC unavailable',
          );
          expect(await handlers.release.execute()).toBe(0);
          approvalStatus.failWith = undefined;
          await expect(
            handlers.reviewUpdate.execute(
              new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
                durationMinutes: 45,
              }),
            ),
          ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });

          approvalStatus.statuses.set('guard-round', status);
          expect(await handlers.release.execute()).toBe(1);
          expect(await handlers.release.execute()).toBe(0);
          expect(await budget.reservation('guard-round')).toMatchObject({
            status: 'released',
            minutes: 0,
          });
          const recovered = (await repo.sheet(sheet.id!))!;
          expect(recovered.reservationRequestId).toBeUndefined();
          expect(recovered.currentApprovalRequestId).toBe('guard-round');
          await handlers.reviewUpdate.execute(
            new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
              durationMinutes: 45,
            }),
          );
          expect(await project(p.projectId)).toMatchObject({
            consumedMinutes: 60,
            reservedMinutes: 0,
          });
          expect(await view(p.projectId)).toMatchObject({
            consumedMinutes: 60,
            reservedMinutes: 0,
          });
          expect(await reserve('wrong-round', sheet.id!)).toMatchObject({
            allowed: false,
          });
          expect(await reserve('guard-round', sheet.id!)).toEqual({
            allowed: true,
          });
          expect(await budget.reservation('guard-round')).toMatchObject({
            status: 'guarded',
            minutes: 0,
            createdAt: now,
          });
        } finally {
          lookup.mockRestore();
        }
      },
    );

    it.each([60, 30])(
      'retains an approved nonpositive guard at %i minutes until the event settles its delta',
      async (minutes) => {
        const p = await seedProject(300);
        const entry = await log(p, 60);
        const sheet = await submit(p);
        const decide = (
          requestId: string,
          decision: 'approved' | 'rejected' = 'approved',
        ) =>
          uow.run(() =>
            apply.execute({
              decision,
              requestId,
              subject: { type: 'timesheet', id: sheet.id! },
              decidedBy: sm.userId,
              occurredAt: now.toISOString(),
            }),
          );
        await reserve('approved-guard-base', sheet.id!);
        await decide('approved-guard-base');
        await handlers.submit.execute(
          new SubmitTimesheetCommand(pm, p.projectId, WEEK, true),
        );
        await handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
            durationMinutes: minutes,
          }),
        );
        await reserve('approved-guard-round', sheet.id!);
        now = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
        approvalStatus.statuses.set('approved-guard-round', 'approved');
        expect(await handlers.release.execute()).toBe(0);
        expect(await budget.reservation('approved-guard-round')).toMatchObject({
          status: 'guarded',
          minutes: 0,
        });
        expect(await repo.sheet(sheet.id!)).toMatchObject({
          reservationRequestId: 'approved-guard-round',
        });
        expect(await project(p.projectId)).toMatchObject({
          consumedMinutes: 60,
          reservedMinutes: 0,
        });
        await expect(
          handlers.reviewUpdate.execute(
            new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
              durationMinutes: 45,
            }),
          ),
        ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });
        expect(await decide('approved-guard-round')).toBe('applied');
        expect(await decide('approved-guard-round')).toBe('ignored');
        expect(await budget.reservation('approved-guard-round')).toMatchObject({
          status: 'committed',
          minutes: minutes - 60,
        });
        expect(await project(p.projectId)).toMatchObject({
          consumedMinutes: minutes,
          reservedMinutes: 0,
        });
        expect(await repo.entry(entry.id)).toMatchObject({
          approval: { approvedMinutes: minutes },
          pendingChange: false,
        });

        await handlers.submit.execute(
          new SubmitTimesheetCommand(pm, p.projectId, WEEK, true),
        );
        await reserve('rejected-guard-round', sheet.id!);
        expect(await decide('rejected-guard-round', 'rejected')).toBe(
          'applied',
        );
        expect(await budget.reservation('rejected-guard-round')).toMatchObject({
          status: 'released',
          minutes: 0,
        });
        expect(
          (await repo.sheet(sheet.id!))!.reservationRequestId,
        ).toBeUndefined();
        expect(await project(p.projectId)).toMatchObject({
          consumedMinutes: minutes,
          reservedMinutes: 0,
        });
      },
    );

    it('releases expired holds when approval is rejected/not_found, clears the sheet and syncs the view', async () => {
      const p = await seedProject(600);
      await log(p, 60);
      const sheet = await submit(p);
      await reserve('e1', sheet.id!);
      expect(await handlers.release.execute()).toBe(0);
      now = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
      approvalStatus.statuses.set('e1', 'not_found');
      expect(await handlers.release.execute()).toBe(1);
      expect(await project(p.projectId)).toMatchObject({
        reservedMinutes: 0,
        consumedMinutes: 0,
      });
      expect(await view(p.projectId)).toMatchObject({ reservedMinutes: 0 });
      expect((await budget.reservation('e1'))!.status).toBe('released');
      expect(
        (await db()
          .collection('timesheets')
          .findOne({ _id: sheet.id as never }))!.reservationRequestId,
      ).toBeUndefined();
      // the sheet is editable again and can be reserved by a fresh request
      expect(await reserve('e2', sheet.id!)).toEqual({ allowed: true });
      now = NOW;
    });
    it('B1: keeps pending/RPC-error holds, commits approved holds in cleanup, and blocks budget overrun on late approval', async () => {
      const p = await seedProject(60);
      await log(p, 60, '2026-11-30');
      const sA = await submit(p, '2026-11-30');
      await log(p, 60, '2026-11-23');
      const sB = await submit(p, '2026-11-23');

      await reserve('reqA', sA.id!);
      now = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);

      // 1. Approval still pending -> cleanup keeps hold; sheet B cannot reserve
      approvalStatus.statuses.set('reqA', 'pending');
      expect(await handlers.release.execute()).toBe(0);
      expect(await project(p.projectId)).toMatchObject({
        reservedMinutes: 60,
        consumedMinutes: 0,
      });
      expect(await reserve('reqB', sB.id!)).toMatchObject({
        allowed: false,
        reason: 'BUDGET_EXCEEDED',
      });

      // 2. Approval service unavailable -> keeps hold without crashing or looping
      approvalStatus.failWith = new Error('rpc down');
      expect(await handlers.release.execute()).toBe(0);
      expect((await budget.reservation('reqA'))!.status).toBe('held');
      approvalStatus.failWith = undefined;

      // 3. Approval became approved before event arrived -> cleanup commits hold & SM edit stays blocked until event arrives
      approvalStatus.statuses.set('reqA', 'approved');
      expect(await handlers.release.execute()).toBe(1);
      expect(await project(p.projectId)).toMatchObject({
        reservedMinutes: 0,
        consumedMinutes: 60,
      });
      expect(await reserve('reqB2', sB.id!)).toMatchObject({
        allowed: false,
        reason: 'BUDGET_EXCEEDED',
      });
      const entryA = (
        await repo.entries({
          projectId: p.projectId,
          from: '2026-11-30',
          to: '2026-11-30',
        })
      )[0]!;
      await expect(
        handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, sA.id!, entryA.id, {
            durationMinutes: 15,
          }),
        ),
      ).rejects.toMatchObject({ code: 'BUDGET_RESERVED' });

      // Delayed approved event applies sheet idempotently without double charging
      expect(
        await uow.run(() =>
          apply.execute({
            decision: 'approved',
            requestId: 'reqA',
            subject: { type: 'timesheet', id: sA.id! },
            decidedBy: sm.userId,
            occurredAt: now.toISOString(),
          }),
        ),
      ).toBe('applied');
      expect(await project(p.projectId)).toMatchObject({
        reservedMinutes: 0,
        consumedMinutes: 60,
      });

      // 4. Released hold cannot bypass capacity on late approval when B holds the freed budget
      now = NOW;
      const p2 = await seedProject(60);
      await log(p2, 60, '2026-11-30');
      const rA = await submit(p2, '2026-11-30');
      await log(p2, 60, '2026-11-23');
      const rB = await submit(p2, '2026-11-23');
      await reserve('relA', rA.id!);
      now = new Date(NOW.getTime() + 25 * 60 * 60 * 1000);
      approvalStatus.statuses.set('relA', 'rejected');
      expect(await handlers.release.execute()).toBe(1);
      expect(await reserve('relB', rB.id!)).toEqual({ allowed: true });
      await expect(
        uow.run(() =>
          apply.execute({
            decision: 'approved',
            requestId: 'relA',
            subject: { type: 'timesheet', id: rA.id! },
            decidedBy: sm.userId,
            occurredAt: now.toISOString(),
            note: 'late private text',
          }),
        ),
      ).resolves.toBe('ignored');
      const snap2 = await budget.snapshot(p2.projectId);
      expect(
        snap2!.consumedMinutes + snap2!.reservedMinutes,
      ).toBeLessThanOrEqual(60);
      expect((await repo.sheet(rA.id!))!.status).toBe('submitted');
      expect(warnings.some((w) => w.includes('insufficient budget'))).toBe(
        true,
      );
      expect(warnings.every((w) => !w.includes('late private text'))).toBe(
        true,
      );
    });
    it('logs safe warning when no hold ever existed (precheck not configured)', async () => {
      const p = await seedProject(600);
      await log(p, 60);
      const sheet = await submit(p);
      await uow.run(() =>
        apply.execute({
          decision: 'approved',
          requestId: 'no-precheck',
          subject: { type: 'timesheet', id: sheet.id! },
          decidedBy: sm.userId,
          occurredAt: now.toISOString(),
          note: 'user note excluded from log',
        }),
      );
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 60,
        reservedMinutes: 0,
      });
      expect(warnings.some((w) => w.includes('pre-check not configured'))).toBe(
        true,
      );
      expect(
        warnings.every((w) => !w.includes('user note excluded from log')),
      ).toBe(true);
    });
  });

  describe('BT6 regressions on real Mongo', () => {
    it('B3: correlates approval rounds via currentApprovalRequestId and durable decidedRequestIds', async () => {
      const p = await seedProject(600);
      await log(p, 60);
      const sheet = await submit(p);

      // Round 1 created event attaches currentApprovalRequestId
      expect(await repo.attachApprovalRequest(sheet.id!, 'req-1')).toBe(true);
      expect(await reserve('wrong-round', sheet.id!)).toEqual({
        allowed: false,
        reason: 'TIMESHEET_NOT_SUBMITTED',
      });
      await expect(
        uow.run(() =>
          apply.execute({
            decision: 'approved',
            requestId: 'wrong-round',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        ),
      ).resolves.toBe('ignored');

      // Round 1 rejected -> PM resubmits (round 2)
      await expect(
        uow.run(() =>
          apply.execute({
            decision: 'rejected',
            requestId: 'req-1',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
            note: 'Round 1 rejected',
          }),
        ),
      ).resolves.toBe('applied');
      const resubmitted = await submit(p);
      expect(resubmitted.status).toBe('submitted');

      // Replay req-1 BEFORE round 2 created arrives -> ignored & reserve refused & attach refused
      expect(await repo.attachApprovalRequest(sheet.id!, 'req-1')).toBe(false);
      expect(await reserve('req-1', sheet.id!)).toEqual({
        allowed: false,
        reason: 'TIMESHEET_NOT_SUBMITTED',
      });
      await expect(
        uow.run(() =>
          apply.execute({
            decision: 'rejected',
            requestId: 'req-1',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        ),
      ).resolves.toBe('ignored');
      await expect(
        uow.run(() =>
          apply.execute({
            decision: 'approved',
            requestId: 'req-1',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        ),
      ).resolves.toBe('ignored');
      expect((await repo.sheet(sheet.id!))!.status).toBe('submitted');

      // Round 2 created + reserved -> stale req-other ignored; req-2 succeeds
      expect(await repo.attachApprovalRequest(sheet.id!, 'req-2')).toBe(true);
      expect(await reserve('req-2', sheet.id!)).toEqual({ allowed: true });
      await expect(
        uow.run(() =>
          apply.execute({
            decision: 'rejected',
            requestId: 'req-other',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        ),
      ).resolves.toBe('ignored');
      expect((await budget.reservation('req-2'))!.status).toBe('held');
      await expect(
        uow.run(() =>
          apply.execute({
            decision: 'approved',
            requestId: 'req-2',
            subject: { type: 'timesheet', id: sheet.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        ),
      ).resolves.toBe('applied');
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 60,
        reservedMinutes: 0,
      });
      expect((await repo.sheet(sheet.id!))!.decidedRequestIds).toEqual([
        'req-1',
        'req-2',
      ]);
    });

    it('B2: member create, update, delete, and cross-week move conflict with concurrent submit/approve on real Mongo barriers', async () => {
      // 1. Update paused at repo.updateEntry barrier while PM submits + SM reserves + approves
      {
        const p = await seedProject(600);
        const e1 = await log(p, 60);
        const s1 = await submit(p);
        await uow.run(() =>
          apply.execute({
            decision: 'rejected',
            requestId: randomUUID(),
            subject: { type: 'timesheet', id: s1.id! },
            decidedBy: sm.userId,
            occurredAt: NOW.toISOString(),
          }),
        );
        let entered!: () => void;
        let proceed!: () => void;
        const waiting = new Promise<void>((r) => (entered = r));
        const release = new Promise<void>((r) => (proceed = r));
        const origUpdate = repo.updateEntry.bind(repo);
        let pausedOnce = false;
        repo.updateEntry = async (entry, expectedVersion) => {
          if (!pausedOnce) {
            pausedOnce = true;
            entered();
            await release;
          }
          return origUpdate(entry, expectedVersion);
        };
        try {
          const pending = handlers.update.execute(
            new UpdateTimeEntryCommand(member, e1.id, { durationMinutes: 120 }),
          );
          await waiting;
          await submit(p);
          await reserve('b2-upd', s1.id!);
          await uow.run(() =>
            apply.execute({
              decision: 'approved',
              requestId: 'b2-upd',
              subject: { type: 'timesheet', id: s1.id! },
              decidedBy: sm.userId,
              occurredAt: NOW.toISOString(),
            }),
          );
          proceed();
          await expect(pending).rejects.toMatchObject({
            code: 'ENTRY_REVIEWED_BY_SM',
          });
          expect((await repo.entry(e1.id))!.durationMinutes).toBe(60);
          expect(await project(p.projectId)).toMatchObject({
            consumedMinutes: 60,
          });
        } finally {
          repo.updateEntry = origUpdate;
        }
      }

      // 2. Create paused at repo.createEntry barrier while PM submits -> aborted & rolled back
      {
        const p = await seedProject(600);
        await log(p, 60);
        let entered!: () => void;
        let proceed!: () => void;
        const waiting = new Promise<void>((r) => (entered = r));
        const release = new Promise<void>((r) => (proceed = r));
        const origCreate = repo.createEntry.bind(repo);
        let pausedOnce = false;
        repo.createEntry = async (entry) => {
          if (!pausedOnce) {
            pausedOnce = true;
            entered();
            await release;
          }
          return origCreate(entry);
        };
        try {
          const pending = handlers.create.execute(
            new CreateTimeEntryCommand(member, {
              projectId: p.projectId,
              taskId: p.taskId,
              workDate: WEEK,
              durationMinutes: 30,
            }),
          );
          await waiting;
          await submit(p);
          proceed();
          await expect(pending).rejects.toMatchObject({
            code: 'TIMESHEET_LOCKED',
          });
          expect(
            await repo.entries({
              projectId: p.projectId,
              from: WEEK,
              to: WEEK,
            }),
          ).toHaveLength(1);
        } finally {
          repo.createEntry = origCreate;
        }
      }

      // 3. Delete paused at repo.deleteEntry barrier while PM submits -> aborted & entry intact
      {
        const p = await seedProject(600);
        const e1 = await log(p, 60);
        let entered!: () => void;
        let proceed!: () => void;
        const waiting = new Promise<void>((r) => (entered = r));
        const release = new Promise<void>((r) => (proceed = r));
        const origDelete = repo.deleteEntry.bind(repo);
        let pausedOnce = false;
        repo.deleteEntry = async (id, userId, expectedVersion) => {
          if (!pausedOnce) {
            pausedOnce = true;
            entered();
            await release;
          }
          return origDelete(id, userId, expectedVersion);
        };
        try {
          const pending = handlers.delete.execute(
            new DeleteTimeEntryCommand(member, e1.id),
          );
          await waiting;
          await submit(p);
          proceed();
          await expect(pending).rejects.toMatchObject({
            code: 'TIMESHEET_LOCKED',
          });
          expect(await repo.entry(e1.id)).not.toBeNull();
        } finally {
          repo.deleteEntry = origDelete;
        }
      }

      // 4. Cross-week move paused at updateEntry while destination week submits -> rejected & stays in source week
      {
        const p = await seedProject(600);
        const eSource = await log(p, 45, WEEK);
        await log(p, 30, '2026-11-23');
        let entered!: () => void;
        let proceed!: () => void;
        const waiting = new Promise<void>((r) => (entered = r));
        const release = new Promise<void>((r) => (proceed = r));
        const origUpdate = repo.updateEntry.bind(repo);
        let pausedOnce = false;
        repo.updateEntry = async (entry, expectedVersion) => {
          if (!pausedOnce) {
            pausedOnce = true;
            entered();
            await release;
          }
          return origUpdate(entry, expectedVersion);
        };
        try {
          const pending = handlers.update.execute(
            new UpdateTimeEntryCommand(member, eSource.id, {
              workDate: '2026-11-23',
            }),
          );
          await waiting;
          await submit(p, '2026-11-23');
          proceed();
          await expect(pending).rejects.toMatchObject({
            code: 'TIMESHEET_LOCKED',
          });
          expect((await repo.entry(eSource.id))!.weekStart).toBe(WEEK);
        } finally {
          repo.updateEntry = origUpdate;
        }
      }

      // 5. Stale version updateEntry rejects with CONCURRENT_UPDATE instead of clobbering adjustments
      {
        const p = await seedProject(600);
        const e1 = await log(p, 60);
        const s1 = await submit(p);
        await handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, s1.id!, e1.id, {
            durationMinutes: 90,
          }),
        );
        const stored = await repo.entry(e1.id);
        await expect(
          repo.updateEntry(
            TimeEntry.reconstitute({
              ...stored!.toSnapshot(),
              durationMinutes: 30,
              version: 2,
            }),
            1,
          ),
        ).rejects.toMatchObject({ code: 'CONCURRENT_UPDATE' });
        expect((await repo.entry(e1.id))!.editedBySm).toBe(true);
      }
    }, 30_000);

    it('S1 + SM-only rule + sumMinutes soft-delete: blocks member/PM edits after SM touch and excludes soft-deleted entries from budget', async () => {
      const p = await seedProject(300);
      const memberEntry = await log(p, 60, WEEK, member);
      const pmEntry = await log(p, 45, WEEK, pm);
      const s1 = await submit(p);

      // SM adjusts member entry and soft-deletes PM entry (no, adjusts PM entry first)
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, s1.id!, memberEntry.id, {
          durationMinutes: 90,
        }),
      );
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, s1.id!, pmEntry.id, {
          note: 'clarify',
        }),
      );
      await uow.run(() =>
        apply.execute({
          decision: 'rejected',
          requestId: 'r-sm-touch',
          subject: { type: 'timesheet', id: s1.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );

      // Member & PM cannot edit or delete entries touched by SM after rejection -> ENTRY_REVIEWED_BY_SM
      for (const [actor, id] of [
        [member, memberEntry.id],
        [pm, pmEntry.id],
      ] as const) {
        await expect(
          handlers.update.execute(
            new UpdateTimeEntryCommand(actor, id, { durationMinutes: 15 }),
          ),
        ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
        await expect(
          handlers.delete.execute(new DeleteTimeEntryCommand(actor, id)),
        ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
      }
      // Persistence hard-delete guard also refuses deleting adjusted rows
      await expect(
        repo.deleteEntry(memberEntry.id, member.userId),
      ).rejects.toMatchObject({
        code: 'TIME_ENTRY_NOT_FOUND',
      });

      // PM resubmits -> SM soft-deletes pmEntry -> soft-deleted entry keeps audit trail but is excluded from budget & views
      await submit(p);
      await handlers.reviewDelete.execute(
        new ReviewDeleteEntryCommand(sm, s1.id!, pmEntry.id),
      );
      const impact = await handlers.impact.execute(
        new GetBudgetImpactQuery(sm, s1.id!),
      );
      expect(impact).toMatchObject({
        requestedMinutes: 90,
        remainingMinutes: 300,
      });
      const detail = (await handlers.get.execute(
        new GetTimesheetQuery(sm, s1.id!),
      )) as {
        totalMinutes: number;
        entries: { id: string; deletedAt?: string; original: unknown }[];
      };
      expect(detail.totalMinutes).toBe(90);
      expect(detail.entries).toHaveLength(2);
      expect(detail.entries.find((e) => e.id === pmEntry.id)).toMatchObject({
        deletedAt: expect.any(String),
        editedBySm: true,
        original: { durationMinutes: 45 },
      });

      await reserve('r-sm-resub', s1.id!);
      await uow.run(() =>
        apply.execute({
          decision: 'approved',
          requestId: 'r-sm-resub',
          subject: { type: 'timesheet', id: s1.id! },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 90,
        reservedMinutes: 0,
      });
      // SM cannot edit an approved timesheet
      await expect(
        handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, s1.id!, memberEntry.id, {
            durationMinutes: 30,
          }),
        ),
      ).rejects.toMatchObject({ code: 'TIMESHEET_NOT_SUBMITTED' });
    });

    it('B4/B5: startup creates unique project/week index on clean database so two projects can submit same week', async () => {
      const dbName = `bt6_upgrade_${randomUUID().replaceAll('-', '')}`;
      const mongoUri = new URL(process.env.TIME_TRACKING_MONGO_URI!);
      mongoUri.pathname = `/${dbName}`;
      const seedConn = await createConnection(mongoUri.toString(), {
        autoIndex: false,
      }).asPromise();

      const registryServerNode = await new Promise<{
        server: HttpServer;
        port: number;
      }>((resolve) => {
        const net = createNetServer();
        net.listen(0, '127.0.0.1', () => {
          const port = (net.address() as { port: number }).port;
          net.close(() => {
            const server = createHttpServer((req, res) => {
              if (
                req.method === 'PUT' &&
                req.url?.startsWith('/v1/instances/')
              ) {
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({ heartbeatIntervalMs: 30_000 }));
                return;
              }
              if (
                req.method === 'DELETE' &&
                req.url?.startsWith('/v1/instances/')
              ) {
                res.writeHead(204);
                res.end();
                return;
              }
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ instances: [] }));
            });
            server.listen(port, '127.0.0.1', () => resolve({ server, port }));
          });
        });
      });
      const getFreePort = () =>
        new Promise<number>((resolve) => {
          const s = createNetServer();
          s.listen(0, '127.0.0.1', () => {
            const port = (s.address() as { port: number }).port;
            s.close(() => resolve(port));
          });
        });

      const savedEnv = { ...process.env };
      let app: Awaited<ReturnType<typeof NestFactory.create>> | undefined;
      try {
        const seedDb = seedConn.db!;

        const suffix = randomUUID().slice(0, 8);
        const upgradeEnv = {
          SERVICE_NAME: 'w-resource-management',
          PORT: String(await getFreePort()),
          HEALTH_PORT: String(await getFreePort()),
          REGISTRY_URL: `http://127.0.0.1:${registryServerNode.port}`,
          MONGODB_URI: mongoUri.toString(),
          RABBITMQ_URI:
            process.env.RESOURCE_INTEGRATION_RABBITMQ_URI ??
            'amqp://guest:guest@127.0.0.1:5672',
          RABBITMQ_QUEUE: `bt6-upg-${suffix}`,
          RABBITMQ_EXCHANGE: `pm.events.bt6upg.${suffix}`,
        };
        Object.assign(process.env, upgradeEnv);
        app = await NestFactory.create(
          AppModule.forRoot({
            env: upgradeEnv,
            relay: { intervalMs: 60_000 },
            authorizationChecker: allowNonSeniorManagerChecker,
          }),
          { logger: false, abortOnError: false },
        );
        await app.init();

        const sheetIndexes = await seedDb.collection('timesheets').indexes();
        expect(sheetIndexes).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              key: { projectId: 1, weekStart: 1 },
              unique: true,
            }),
          ]),
        );
        for (const col of [
          'projects',
          'tasks',
          'project_list_view',
          'task_list_view',
          'time_entries',
          'budget_reservations',
        ]) {
          expect(
            (await seedDb.collection(col).indexes()).length,
          ).toBeGreaterThan(1);
        }
        expect(
          await seedDb
            .listCollections({ name: 'resource_migrations' })
            .toArray(),
        ).toEqual([]);

        // Two distinct projects can submit the exact same week without E11000 / CONCURRENT_UPDATE
        const uowUp = new UnitOfWork(seedConn);
        const tsRepoUp = new MongooseTimeTrackingRepository(seedConn, uowUp);
        const nowUp = new Date();
        const saveSheetForExistingProject = async (
          sheet: Timesheet,
          version: number,
        ) => {
          await seedDb
            .collection<any>('projects')
            .insertOne({
              _id: sheet.projectId,
              key: sheet.projectId,
              status: 'active',
              deletedAt: null,
            });
          await uowUp.run(() => tsRepoUp.saveSheet(sheet, version));
        };
        await saveSheetForExistingProject(
          Timesheet.reconstitute({
            id: randomUUID(),
            projectId: randomUUID(),
            weekStart: WEEK,
            status: 'submitted',
            version: 1,
            createdAt: nowUp,
            updatedAt: nowUp,
          }),
          0,
        );
        await saveSheetForExistingProject(
          Timesheet.reconstitute({
            id: randomUUID(),
            projectId: randomUUID(),
            weekStart: WEEK,
            status: 'submitted',
            version: 1,
            createdAt: nowUp,
            updatedAt: nowUp,
          }),
          0,
        );
        expect(
          await seedDb
            .collection('timesheets')
            .countDocuments({ weekStart: WEEK }),
        ).toBe(2);
      } finally {
        await app?.close().catch(() => undefined);
        await new Promise<void>((resolve) =>
          registryServerNode.server.close(() => resolve()),
        );
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
        await seedConn.dropDatabase().catch(() => undefined);
        await seedConn.close().catch(() => undefined);
      }
    }, 30_000);
  });

  describe('project document', () => {
    it('keeps budget counters when a stale project save replaces the document', async () => {
      const p = await seedProject(600);
      await log(p, 60);
      const sheet = await submit(p);
      // Read before the reservation moves the counters, save after: the full
      // replace must not bring the old counters back.
      const stale = (await projects.find(p.projectId))!;
      expect(stale.reservedMinutes).toBe(0);
      await reserve('keep', sheet.id!);
      stale.name = 'Renamed';
      stale.version += 1;
      stale.updatedAt = '2026-12-02T00:00:00.000Z';
      // the submit bumped approvalRevision, so the guard still matches this read
      expect(await projects.save(stale, stale.version - 1)).toBe(true);
      const row = await project(p.projectId);
      expect(row).toMatchObject({
        name: 'Renamed',
        budgetMinutes: 600,
        reservedMinutes: 60,
        consumedMinutes: 0,
      });
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row.updatedAt).toBeInstanceOf(Date);
    });
  });

  describe('approved resubmission rounds (RS-D1..RS-D6)', () => {
    const decide = (
      id: string,
      requestId: string,
      decision: 'approved' | 'rejected' = 'approved',
    ) =>
      uow.run(() =>
        apply.execute({
          decision,
          requestId,
          subject: { type: 'timesheet', id },
          decidedBy: sm.userId,
          occurredAt: NOW.toISOString(),
        }),
      );
    const resubmit = (
      p: { projectId: string },
      includeApproved = false,
      week = WEEK,
    ) =>
      handlers.submit.execute(
        new SubmitTimesheetCommand(pm, p.projectId, week, includeApproved),
      );

    it('allows new logs in an approved week and excludes approved rows unless requested', async () => {
      const p = await seedProject(300);
      const old = await log(p, 60);
      const sheet = await submit(p);
      await reserve('rs1-first', sheet.id!);
      await decide(sheet.id!, 'rs1-first');
      const fresh = await log(p, 30);
      await expect(
        handlers.update.execute(
          new UpdateTimeEntryCommand(member, old.id, { durationMinutes: 15 }),
        ),
      ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
      await expect(
        handlers.delete.execute(new DeleteTimeEntryCommand(member, old.id)),
      ).rejects.toMatchObject({ code: 'ENTRY_REVIEWED_BY_SM' });
      await resubmit(p);
      const detail = await handlers.get.execute(
        new GetTimesheetQuery(sm, sheet.id!),
      );
      expect(detail.entries!.map((entry) => entry.id)).toEqual([fresh.id]);
      await expect(
        handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, sheet.id!, old.id, {
            durationMinutes: 90,
          }),
        ),
      ).rejects.toMatchObject({ code: 'ENTRY_OUTSIDE_ROUND' });
      await expect(
        handlers.reviewDelete.execute(
          new ReviewDeleteEntryCommand(sm, sheet.id!, old.id),
        ),
      ).rejects.toMatchObject({ code: 'ENTRY_OUTSIDE_ROUND' });
      expect(
        await handlers.impact.execute(new GetBudgetImpactQuery(sm, sheet.id!)),
      ).toMatchObject({
        deltaMinutes: 30,
        unapprovedMinutes: 30,
        approvedDeltaMinutes: 0,
      });
      await reserve('rs1-new', sheet.id!);
      await decide(sheet.id!, 'rs1-new');
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 90,
        reservedMinutes: 0,
      });
      expect((await repo.entry(old.id))!.approval!.approvedMinutes).toBe(60);
      expect((await repo.entry(fresh.id))!.approval!.approvedMinutes).toBe(30);
      expect((await repo.sheet(sheet.id!))!.round).toBe(2);
    });

    it.each([90, 60, 30])(
      'settles positive, zero, and negative approved deltas at %i minutes',
      async (minutes) => {
        const p = await seedProject(300);
        const entry = await log(p, 60);
        const sheet = await submit(p);
        await reserve('rs1-base', sheet.id!);
        await decide(sheet.id!, 'rs1-base');
        await resubmit(p, true);
        await handlers.reviewUpdate.execute(
          new ReviewUpdateEntryCommand(sm, sheet.id!, entry.id, {
            durationMinutes: minutes,
          }),
        );
        expect(
          await handlers.impact.execute(
            new GetBudgetImpactQuery(sm, sheet.id!),
          ),
        ).toMatchObject({
          deltaMinutes: minutes - 60,
          approvedMinutes: 60,
          currentApprovedMinutes: minutes,
          unapprovedMinutes: 0,
        });
        await reserve('rs1-delta', sheet.id!);
        const reservation = await budget.reservation('rs1-delta');
        expect(reservation?.toSnapshot()).toEqual(
          minutes > 60
            ? expect.objectContaining({ minutes: 30, status: 'held' })
            : expect.objectContaining({ minutes: 0, status: 'guarded' }),
        );
        await decide(sheet.id!, 'rs1-delta');
        await decide(sheet.id!, 'rs1-delta');
        expect(await project(p.projectId)).toMatchObject({
          consumedMinutes: minutes,
          reservedMinutes: 0,
        });
        expect(await view(p.projectId)).toMatchObject({
          consumedMinutes: minutes,
          reservedMinutes: 0,
        });
        expect(await repo.entry(entry.id)).toMatchObject({
          approval: { approvedMinutes: minutes },
          pendingChange: false,
          original: { durationMinutes: 60 },
        });
      },
    );

    it('keeps prior approval on rejection and automatically includes pending changes and deletions', async () => {
      const p = await seedProject(300);
      const changed = await log(p, 60);
      const deleted = await log(p, 30);
      const sheet = await submit(p);
      await reserve('rs1-initial', sheet.id!);
      await decide(sheet.id!, 'rs1-initial');
      const fresh = await log(p, 15);
      await resubmit(p, true);
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheet.id!, changed.id, {
          durationMinutes: 90,
        }),
      );
      await handlers.reviewDelete.execute(
        new ReviewDeleteEntryCommand(sm, sheet.id!, deleted.id),
      );
      await decide(sheet.id!, 'rs1-reject', 'rejected');
      expect(await project(p.projectId)).toMatchObject({ consumedMinutes: 90 });
      expect(await repo.entry(changed.id)).toMatchObject({
        approval: { approvedMinutes: 60 },
        pendingChange: true,
      });
      const removed = await repo.getEntryModel().findById(deleted.id).lean();
      expect(removed).toMatchObject({
        approval: { approvedMinutes: 30 },
        pendingChange: true,
        deletedAt: expect.any(Date),
      });
      await handlers.update.execute(
        new UpdateTimeEntryCommand(member, fresh.id, { durationMinutes: 30 }),
      );
      await resubmit(p);
      const detail = await handlers.get.execute(
        new GetTimesheetQuery(sm, sheet.id!),
      );
      expect(detail.entries!.map((entry) => entry.id).sort()).toEqual(
        [changed.id, deleted.id, fresh.id].sort(),
      );
      expect(
        await handlers.impact.execute(new GetBudgetImpactQuery(sm, sheet.id!)),
      ).toMatchObject({
        deltaMinutes: 30,
        unapprovedMinutes: 30,
        approvedDeltaMinutes: 0,
      });
      await reserve('rs1-final', sheet.id!);
      await decide(sheet.id!, 'rs1-final');
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 120,
        reservedMinutes: 0,
      });
      expect(
        await repo.getEntryModel().findById(deleted.id).lean(),
      ).toMatchObject({
        approval: { approvedMinutes: 0 },
        pendingChange: false,
        deletedAt: expect.any(Date),
      });
    });

    it('clamps an approved deletion refund at zero', async () => {
      const p = await seedProject(300);
      const entry = await log(p, 60);
      const sheet = await submit(p);
      await decide(sheet.id!, 'rs1-clamp-base');
      await resubmit(p, true);
      await handlers.reviewDelete.execute(
        new ReviewDeleteEntryCommand(sm, sheet.id!, entry.id),
      );
      await db()
        .collection('projects')
        .updateOne(
          { _id: p.projectId as never },
          { $set: { consumedMinutes: 30 } },
        );
      await reserve('rs1-clamp', sheet.id!);
      await decide(sheet.id!, 'rs1-clamp');
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 0,
        reservedMinutes: 0,
      });
    });

    it('two concurrent positive delta approvals reserve only the increment and cannot exceed budget', async () => {
      const p = await seedProject(150);
      const a = await log(p, 60);
      const b = await log(p, 60, '2026-11-23');
      const sheetA = await submit(p);
      const sheetB = await submit(p, '2026-11-23');
      await reserve('rs1-a0', sheetA.id!);
      await decide(sheetA.id!, 'rs1-a0');
      await reserve('rs1-b0', sheetB.id!);
      await decide(sheetB.id!, 'rs1-b0');
      await resubmit(p, true);
      await resubmit(p, true, '2026-11-23');
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheetA.id!, a.id, {
          durationMinutes: 90,
        }),
      );
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm2, sheetB.id!, b.id, {
          durationMinutes: 90,
        }),
      );
      const results = await Promise.all([
        reserve('rs1-a1', sheetA.id!),
        reserve('rs1-b1', sheetB.id!, sm2),
      ]);
      expect(results.filter((result) => result.allowed)).toHaveLength(1);
      expect(
        results.filter((result) => result.reason === 'BUDGET_EXCEEDED'),
      ).toHaveLength(1);
      const i = results[0].allowed ? 0 : 1;
      const id = i === 0 ? sheetA.id! : sheetB.id!;
      await Promise.all([
        decide(id, i === 0 ? 'rs1-a1' : 'rs1-b1'),
        decide(id, i === 0 ? 'rs1-a1' : 'rs1-b1'),
      ]);
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 150,
        reservedMinutes: 0,
      });
    });

    it('concurrent positive and negative delta decisions preserve both changes', async () => {
      const p = await seedProject(300);
      const a = await log(p, 60);
      const b = await log(p, 60, '2026-11-23');
      const sheetA = await submit(p);
      const sheetB = await submit(p, '2026-11-23');
      await decide(sheetA.id!, 'rs1-mix-a0');
      await decide(sheetB.id!, 'rs1-mix-b0');
      await resubmit(p, true);
      await resubmit(p, true, '2026-11-23');
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm, sheetA.id!, a.id, {
          durationMinutes: 90,
        }),
      );
      await handlers.reviewUpdate.execute(
        new ReviewUpdateEntryCommand(sm2, sheetB.id!, b.id, {
          durationMinutes: 30,
        }),
      );
      await Promise.all([
        reserve('rs1-mix-a1', sheetA.id!),
        reserve('rs1-mix-b1', sheetB.id!, sm2),
      ]);
      await Promise.all([
        decide(sheetA.id!, 'rs1-mix-a1'),
        decide(sheetB.id!, 'rs1-mix-b1'),
      ]);
      expect(await project(p.projectId)).toMatchObject({
        consumedMinutes: 120,
        reservedMinutes: 0,
      });
    });
  });

  describe('lists and indexes', () => {
    it('lists project timesheets by keyset and passes assertIndexedList', async () => {
      const p = await seedProject();
      const sheetIds: string[] = [];
      for (let i = 0; i < 4; i++) {
        const d = new Date(Date.UTC(2026, 9, 5 + i * 7))
          .toISOString()
          .slice(0, 10);
        await log(p, 15, d);
        sheetIds.push((await submit(p, d)).id!);
      }
      const first = await handlers.list.execute(
        new ListProjectTimesheetsQuery(pm, {
          projectId: p.projectId,
          limit: 3,
        }),
      );
      expect(first.items.map((i) => i.weekStart)).toEqual([
        '2026-10-26',
        '2026-10-19',
        '2026-10-12',
      ]);
      const next = await handlers.list.execute(
        new ListProjectTimesheetsQuery(pm, {
          projectId: p.projectId,
          limit: 3,
          cursor: first.pageInfo.nextCursor!,
        }),
      );
      expect(next.items.map((i) => i.weekStart)).toEqual(['2026-10-05']);
      await expect(
        handlers.list.execute(
          new ListProjectTimesheetsQuery(
            { userId: randomUUID(), permissions: perms() },
            { projectId: p.projectId },
          ),
        ),
      ).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' });

      const bulk = randomUUID();
      const docs = Array.from({ length: 60 }, (_, i) => ({
        _id: randomUUID(),
        projectId: i % 2 ? bulk : 'other',
        weekStart: `2025-${String((i % 12) + 1).padStart(2, '0')}-${String(Math.floor(i / 12) + 1).padStart(2, '0')}`,
        status: i % 3 ? 'submitted' : 'approved',
        createdAt: NOW,
        updatedAt: NOW,
        version: 1,
      }));
      await repo.getSheetModel().insertMany(docs as never[]);
      await assertIndexedList(repo.getSheetModel(), timesheetListSpec, {
        sampleFilters: {
          projectId: bulk,
          status: 'submitted',
          weekStart: () => ({ weekStart: { $gte: '2025-01-01' } }),
        },
        limit: 5,
      });
      const entryDocs = Array.from({ length: 60 }, (_, i) => ({
        _id: randomUUID(),
        userId: i % 2 === 0 ? member.userId : 'other-user',
        projectId: p.projectId,
        taskId: p.taskId,
        workDate: `2026-11-${String((Math.floor(i / 3) % 20) + 5).padStart(2, '0')}`,
        weekStart: '2026-11-02',
        durationMinutes: 60,
        billable: false,
        createdBy: member.userId,
        createdAt: NOW,
        updatedAt: NOW,
      }));
      await repo.getEntryModel().insertMany(entryDocs as never[]);
      await assertIndexedList(repo.getEntryModel(), timeEntryListSpec, {
        sampleFilters: {
          userId: member.userId,
          projectId: p.projectId,
          workDate: () => ({
            workDate: { $gte: '2026-11-01', $lte: '2026-11-28' },
          }),
        },
        limit: 5,
      });
    }, 60_000);
  });
});
