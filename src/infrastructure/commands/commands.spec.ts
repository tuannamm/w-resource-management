import { approvalCommandVectors } from '../../../test/helpers/approval-command-vectors';
import { randomUUID } from 'node:crypto';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  CreateApprovalRequestCommand,
  CreateApprovalRequestData,
  UpdateParticipantsCommand,
  UpdateParticipantsData,
} from './index';

const originalSource = process.env.SERVICE_NAME;
afterAll(() => {
  if (originalSource === undefined) delete process.env.SERVICE_NAME;
  else process.env.SERVICE_NAME = originalSource;
});

function createData() {
  return {
    subject: { type: 'task', id: randomUUID(), label: 'Task' },
    scope: { type: 'project', id: randomUUID(), label: 'Project' },
    participants: { projectManager: [randomUUID()] },
  };
}
function reassignData() {
  return {
    scope: { type: 'project', id: randomUUID(), label: 'Project' },
    role: 'projectManager',
    userIds: [randomUUID()],
    revision: 1,
  };
}

it('declares the outgoing command contract', () => {
  process.env.SERVICE_NAME = 'w-resource-management';
  expect(new CreateApprovalRequestCommand(createData())).toMatchObject({
    target: 'w-manage-approval',
    pattern: 'approval.create_request',
    version: 2,
  });
  expect(new UpdateParticipantsCommand(reassignData())).toMatchObject({
    target: 'w-manage-approval',
    pattern: 'approval.update_participants',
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
          : UpdateParticipantsData;
      const errors = validateSync(plainToInstance(dto, data), {
        whitelist: true,
        forbidNonWhitelisted: true,
        forbidUnknownValues: true,
      });
      expect(errors.length === 0).toBe(valid);
    },
  );
});
