import 'reflect-metadata';
import {
  findHandlersMissingInput,
  parseGatewayInput,
} from '@lib-infrastructure/gateway-rpc/worker';
import { ProjectController } from '../project.controller';
import { TaskController } from '../task.controller';
import { MemberController } from '../member.controller';
import { ResourceController } from '../resource.controller';
import { TimeTrackingController } from '../time-tracking/time-tracking.controller';
import * as inputs from './inputs';
import {
  UpdateProjectInput,
  UpdateTaskInput,
  UpdateTimeEntryInput,
} from './inputs';
const id = '00000000-0000-4000-8000-000000000001';
it('covers all message handlers with input metadata and checks reserved DTO keys', () => {
  expect(
    findHandlersMissingInput([
      ProjectController,
      TaskController,
      MemberController,
      ResourceController,
      TimeTrackingController,
    ]),
  ).toEqual([]);
});
it.each<[new () => object, string, string]>([
  [UpdateProjectInput, 'projectId', 'name'],
  [UpdateTaskInput, 'taskId', 'title'],
  [UpdateTimeEntryInput, 'entryId', 'note'],
])(
  'PATCH rejects empty and null, removes undefined',
  (type, idKey, field) => {
    expect(() =>
      parseGatewayInput(type, { [idKey]: id, [field]: undefined }),
    ).toThrow(
      expect.objectContaining({ message: 'At least one field is required' }),
    );
    expect(() =>
      parseGatewayInput(type, { [idKey]: id, [field]: null }),
    ).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    const value = parseGatewayInput(type, {
      [idKey]: id,
      [field]: 'changed',
      unknown: undefined,
    });
    expect(value).not.toHaveProperty('unknown');
    expect(() =>
      parseGatewayInput(type, { [idKey]: id, [field]: 'changed', extra: true }),
    ).toThrow(expect.objectContaining({ details: { fields: ['extra'] } }));
  },
);

it('rejects a MessagePattern without an input declaration at boot', async () => {
  const { Controller, Module } = await import('@nestjs/common');
  const { MessagePattern } = await import('@nestjs/microservices');
  const { Test } = await import('@nestjs/testing');
  const { GatewayRpcModule } =
    await import('@lib-infrastructure/gateway-rpc/worker');
  @Controller()
  class MissingInputController {
    @MessagePattern('missing.input')
    handle() {
      return true;
    }
  }
  @Module({
    imports: [GatewayRpcModule.forRoot()],
    controllers: [MissingInputController],
  })
  class FixtureModule {}
  const fixture = await Test.createTestingModule({
    imports: [FixtureModule],
  }).compile();
  await expect(fixture.init()).rejects.toThrow('missing.input');
  await fixture.close();
});

it('declares validators for every DTO field', async () => {
  const { getMetadataStorage } = await import('class-validator');
  for (const input of Object.values(inputs)) {
    const fields = Object.keys(new input());
    const validated = new Set(
      getMetadataStorage()
        .getTargetValidationMetadatas(input, '', false, false)
        .map((entry) => entry.propertyName),
    );
    expect({
      dto: input.name,
      missing: fields.filter((field) => !validated.has(field)),
    }).toEqual({ dto: input.name, missing: [] });
  }
});
