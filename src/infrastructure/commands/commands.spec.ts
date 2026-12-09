import { approvalCommandVectors } from '../../../test/helpers/approval-command-vectors';
import { randomUUID } from 'node:crypto';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  CreateApprovalRequestCommand,
  CreateApprovalRequestData,
  ReassignApproversCommand,
  ReassignApproversData,
} from './index';

const originalSource = process.env.SERVICE_NAME;
afterAll(() => {
  if (originalSource === undefined) delete process.env.SERVICE_NAME;
  else process.env.SERVICE_NAME = originalSource;
});

function createData(overrides: Record<string, unknown> = {}) {
  return {
    subject: { type: 'task', id: randomUUID(), label: 'Complete task' },
    scope: { projectId: randomUUID(), label: 'Project' },
    scopeRevision: 1,
    approvers: [randomUUID(), randomUUID()],
    ...overrides,
  };
}

function reassignData(overrides: Record<string, unknown> = {}) {
  return {
    scope: { projectId: randomUUID(), label: 'Project' },
    scopeRevision: 1,
    approvers: [randomUUID()],
    ...overrides,
  };
}

function invalidProperties<T extends object>(
  klass: ClassConstructor<T>,
  data: Record<string, unknown>,
): string[] {
  return validateSync(plainToInstance(klass, data)).map(
    (error) => error.property,
  );
}

it('accepts valid create and reassign data', () => {
  expect(
    invalidProperties(CreateApprovalRequestData, createData()),
  ).toHaveLength(0);
  expect(
    invalidProperties(
      CreateApprovalRequestData,
      createData({ scope: undefined, scopeRevision: undefined }),
    ),
  ).toHaveLength(0);
  expect(invalidProperties(ReassignApproversData, reassignData())).toHaveLength(
    0,
  );
});

it('accepts non-UUID subject, project and approver IDs', () => {
  expect(
    invalidProperties(CreateApprovalRequestData, {
      subject: { type: 'task', id: 'business-task-key', label: 'Task' },
      scope: { projectId: 'business-project-key', label: 'Project' },
      scopeRevision: 1,
      approvers: ['business-user-key'],
    }),
  ).toEqual([]);
  expect(
    invalidProperties(ReassignApproversData, {
      scope: { projectId: 'business-project-key', label: 'Project' },
      scopeRevision: 1,
      approvers: ['business-user-key'],
    }),
  ).toEqual([]);
});

const duplicateApprover = randomUUID();
it.each([
  [
    'blank subject label',
    createData({ subject: { type: 'task', id: randomUUID(), label: ' ' } }),
    'subject',
  ],
  [
    'subject label over 200 characters',
    createData({
      subject: { type: 'task', id: randomUUID(), label: 'x'.repeat(201) },
    }),
    'subject',
  ],
  [
    'more than 50 approvers',
    createData({
      approvers: Array.from({ length: 51 }, () => randomUUID()),
    }),
    'approvers',
  ],
  [
    'duplicate approvers',
    createData({ approvers: [duplicateApprover, duplicateApprover] }),
    'approvers',
  ],
])('rejects create data with %s', (_name, data, property) => {
  expect(invalidProperties(CreateApprovalRequestData, data)).toContain(
    property,
  );
});

it('rejects a reassign request without scope', () => {
  expect(
    invalidProperties(ReassignApproversData, { approvers: [randomUUID()] }),
  ).toContain('scope');
});

it('declares the outgoing command contract', () => {
  process.env.SERVICE_NAME = 'w-resource-management';
  expect(new CreateApprovalRequestCommand(createData())).toMatchObject({
    target: 'w-manage-approval',
    pattern: 'approval.create_request',
    version: 1,
  });
  expect(new ReassignApproversCommand(reassignData())).toMatchObject({
    target: 'w-manage-approval',
    pattern: 'approval.reassign_approvers',
    version: 1,
  });
});

describe('approval command contract vectors', () => {
  it.each(approvalCommandVectors)(
    '$command: $name',
    ({ command, data, valid }) => {
      const dto: ClassConstructor<object> =
        command === 'create'
          ? CreateApprovalRequestData
          : ReassignApproversData;
      const errors = validateSync(plainToInstance(dto, data), {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
      });
      expect(errors.length === 0).toBe(valid);
    },
  );
});
