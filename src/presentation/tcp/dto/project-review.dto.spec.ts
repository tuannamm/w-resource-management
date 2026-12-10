import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { parseGatewayInput } from '@lib-infrastructure/gateway-rpc/worker';
import {
  ProjectReserveBudgetInput,
  ProjectReviewAddInput,
  ProjectReviewDeleteInput,
  ProjectReviewInput,
  ProjectReviewUpdateInput,
} from './project-review.dto';
import { ProjectReviewController } from '../project-review.controller';
import { ConfigService } from '@nestjs/config';
import { ListProjectsInput } from './inputs';

const projectId = randomUUID(),
  entryId = randomUUID(),
  taskId = randomUUID();
it.each(['active', 'submitted', 'completed', 'archived'])(
  'project list accepts lifecycle status %s',
  (status) => {
    expect(parseGatewayInput(ListProjectsInput, { status })).toMatchObject({
      status,
    });
  },
);
it('requires project reviewRound and version on every review mutation', () => {
  const valid = {
    projectId,
    reviewRound: 1,
    version: 2,
    taskId,
    workDate: '2026-12-01',
    durationMinutes: 30,
  };
  expect(parseGatewayInput(ProjectReviewAddInput, valid)).toMatchObject(valid);
  expect(
    parseGatewayInput(ProjectReviewUpdateInput, {
      projectId,
      entryId,
      reviewRound: 1,
      version: 2,
      durationMinutes: 45,
    }),
  ).toMatchObject({ version: 2 });
  expect(
    parseGatewayInput(ProjectReviewDeleteInput, {
      projectId,
      entryId,
      reviewRound: 1,
      version: 2,
    }),
  ).toMatchObject({ version: 2 });
  for (const field of ['version', 'reviewRound']) {
    const invalid = { ...valid };
    delete invalid[field];
    expect(() => parseGatewayInput(ProjectReviewAddInput, invalid)).toThrow();
  }
  expect(() =>
    parseGatewayInput(ProjectReviewUpdateInput, {
      projectId,
      entryId,
      reviewRound: 0,
      version: 1,
    }),
  ).toThrow();
});
it('validates project precheck subject and restricts reserveBudget to configured approval system actor', () => {
  const input = {
    subject: { type: 'project' as const, id: projectId },
    deciderId: randomUUID(),
  };
  expect(parseGatewayInput(ProjectReserveBudgetInput, input)).toMatchObject(
    input,
  );
  expect(() =>
    parseGatewayInput(ProjectReserveBudgetInput, { deciderId: 'sm' }),
  ).toThrow();
  expect(() =>
    parseGatewayInput(ProjectReserveBudgetInput, {
      ...input,
      subject: { type: 'timesheet', id: projectId },
    }),
  ).toThrow();
  const reserve = jest.fn(async () => ({ allowed: true }));
  const controller = new ProjectReviewController(
    {} as never,
    {} as never,
    { reserve } as never,
    new ConfigService(),
  );
  expect(() =>
    controller.reserve(
      input,
      { userId: randomUUID(), permissions: new Set() },
      randomUUID(),
    ),
  ).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
  expect(() =>
    controller.reserve(
      input,
      { userId: 'system:w-manage-approval', permissions: new Set() },
      undefined,
    ),
  ).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  controller.reserve(
    input,
    { userId: 'system:w-manage-approval', permissions: new Set() },
    'request-id',
  );
  expect(reserve).toHaveBeenCalledWith('request-id', projectId);
});
it('converts the delete query strings to numbers and rejects non-integers', () => {
  const base = { projectId, entryId };
  expect(
    parseGatewayInput(ProjectReviewDeleteInput, {
      ...base,
      reviewRound: '1',
      version: '2',
    }),
  ).toMatchObject({ reviewRound: 1, version: 2 });
  for (const version of ['', 'x', '1.5', '0', ['1', '2']])
    expect(() =>
      parseGatewayInput(ProjectReviewDeleteInput, {
        ...base,
        reviewRound: '1',
        version,
      }),
    ).toThrow();
});
it('parses review filters from query strings and rejects malformed ones', () => {
  expect(
    parseGatewayInput(ProjectReviewInput, {
      projectId,
      userId: entryId,
      taskId,
      weekStart: '2026-11-30',
      includeDeleted: 'false',
    }),
  ).toMatchObject({ taskId, userId: entryId, includeDeleted: false });
  expect(
    parseGatewayInput(ProjectReviewInput, {
      projectId,
      includeDeleted: 'true',
    }),
  ).toMatchObject({ includeDeleted: true });
  for (const bad of [
    { userId: 'x' },
    { taskId: 'x' },
    { weekStart: '2026-02-30' },
    { weekStart: '30/11/2026' },
    { includeDeleted: 'no' },
    { includeDeleted: '' },
  ])
    expect(() =>
      parseGatewayInput(ProjectReviewInput, { projectId, ...bad }),
    ).toThrow();
});
