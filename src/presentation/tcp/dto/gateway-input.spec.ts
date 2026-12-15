import { TaskCommentController } from '../task-comment.controller';
import { AddTaskCommentInput, EditTaskCommentInput, DeleteTaskCommentInput, ListTaskCommentsInput } from './task-comment.dto';
import { ListProjectActivitiesInput } from './project-activities.dto';
import 'reflect-metadata';
import {
  PATTERN_HANDLER_METADATA,
  PATTERN_METADATA,
} from '@nestjs/microservices/constants';
import { PatternHandler } from '@nestjs/microservices/enums/pattern-handler.enum';
import {
  findGatewayRpcIssues,
  parseGatewayInput,
  readPayloadParams,
} from '@lib-infrastructure/gateway-rpc/worker';
import { ProjectController } from '../project.controller';
import { TaskController } from '../task.controller';
import { TaskAttachmentController } from '../task-attachment.controller';
import { MemberController } from '../member.controller';
import { ResourceController } from '../resource.controller';
import { TimeTrackingController } from '../time-tracking/time-tracking.controller';
import * as inputs from './inputs';
import {
  ConfirmTaskAttachmentInput,
  DeleteTaskAttachmentInput,
  GetTaskAttachmentUrlInput,
  ListTaskAttachmentsInput,
  PrepareTaskAttachmentInput,
} from './task-attachment.dto';
import { TypeController } from '../type.controller';
import {
  CreateTypeInput,
  SetTypeActiveInput,
  AddFieldInput,
  UpdateFieldInput,
  ReorderFieldsInput,
  GetSchemaInput,
  UpdateTypeInput,
} from './type.dto';
import {
  AddMemberInput,
  ArchiveProjectInput,
  AssignTaskInput,
  BatchTaskCustomFieldsInput,
  ChangeTaskStatusInput,
  CreateProjectInput,
  CreateTaskInput,
  CreateTimeEntryInput,
  DeleteProjectInput,
  DeleteTaskInput,
  DeleteTimeEntryInput,
  GetProjectWeekInput,
  GetProjectInput,
  GetTaskInput,
  GetTimesheetInput,
  ListMembersInput,
  ListMyTasksInput,
  ListMyTimeEntriesInput,
  ListProjectTimeEntriesInput,
  ListProjectsInput,
  ListTasksInput,
  ListProjectTimesheetsInput,
  GetBudgetImpactInput,
  ReviewAddEntryInput,
  ReviewUpdateEntryInput,
  ReviewDeleteEntryInput,
  ReserveBudgetInput,
  RemoveMemberInput,
  RestoreProjectInput,
  SetProjectManagerInput,
  SubmitTimesheetInput,
  UpdateProjectInput,
  UpdateTaskInput,
  UpdateTimeEntryInput,
} from './inputs';

const id = '00000000-0000-4000-8000-000000000001';
const controllers = [
  ProjectController,
  TaskController,
  TaskAttachmentController,
  TaskCommentController,
  MemberController,
  ResourceController,
  TimeTrackingController,
  TypeController,
];

const EXPECTED_INPUT_HANDLERS: Record<string, new () => object> = {
  'resource.projectTypes.create': CreateTypeInput,
  'resource.projectTypes.update': UpdateTypeInput,
  'resource.projectTypes.activate': SetTypeActiveInput,
  'resource.projectTypes.deactivate': SetTypeActiveInput,
  'resource.taskTypes.create': CreateTypeInput,
  'resource.taskTypes.update': UpdateTypeInput,
  'resource.taskTypes.activate': SetTypeActiveInput,
  'resource.taskTypes.deactivate': SetTypeActiveInput,
  'resource.taskTypes.addField': AddFieldInput,
  'resource.taskTypes.updateField': UpdateFieldInput,
  'resource.taskTypes.reorderFields': ReorderFieldsInput,
  'resource.taskTypes.getSchema': GetSchemaInput,
  'projects.activities.list': ListProjectActivitiesInput,
  'resource.projects.list': ListProjectsInput,
  'resource.projects.create': CreateProjectInput,
  'resource.projects.get': GetProjectInput,
  'resource.projects.update': UpdateProjectInput,
  'resource.projects.archive': ArchiveProjectInput,
  'resource.projects.restore': RestoreProjectInput,
  'resource.projects.delete': DeleteProjectInput,
  'resource.projects.setManager': SetProjectManagerInput,
  'resource.tasks.list': ListTasksInput,
  'resource.tasks.listMine': ListMyTasksInput,
  'resource.tasks.create': CreateTaskInput,
  'resource.tasks.get': GetTaskInput,
  'resource.tasks.customFields.batch': BatchTaskCustomFieldsInput,
  'resource.tasks.update': UpdateTaskInput,
  'resource.tasks.changeStatus': ChangeTaskStatusInput,
  'resource.tasks.assign': AssignTaskInput,
  'resource.tasks.delete': DeleteTaskInput,
  'resource.tasks.comments.add': AddTaskCommentInput,
  'resource.tasks.comments.edit': EditTaskCommentInput,
  'resource.tasks.comments.delete': DeleteTaskCommentInput,
  'resource.tasks.comments.list': ListTaskCommentsInput,
  'resource.tasks.attachments.prepare': PrepareTaskAttachmentInput,
  'resource.tasks.attachments.confirm': ConfirmTaskAttachmentInput,
  'resource.tasks.attachments.list': ListTaskAttachmentsInput,
  'resource.tasks.attachments.url': GetTaskAttachmentUrlInput,
  'resource.tasks.attachments.delete': DeleteTaskAttachmentInput,
  'resource.projects.members.list': ListMembersInput,
  'resource.projects.members.add': AddMemberInput,
  'resource.projects.members.remove': RemoveMemberInput,
  'resource.timeEntries.create': CreateTimeEntryInput,
  'resource.timeEntries.update': UpdateTimeEntryInput,
  'resource.timeEntries.delete': DeleteTimeEntryInput,
  'resource.timeEntries.listMine': ListMyTimeEntriesInput,
  'resource.timeEntries.listByProject': ListProjectTimeEntriesInput,
  'resource.timesheets.getWeek': GetProjectWeekInput,
  'resource.timesheets.submit': SubmitTimesheetInput,
  'resource.timesheets.listByProject': ListProjectTimesheetsInput,
  'resource.timesheets.get': GetTimesheetInput,
  'resource.timesheets.budgetImpact': GetBudgetImpactInput,
  'resource.timesheets.entries.add': ReviewAddEntryInput,
  'resource.timesheets.entries.update': ReviewUpdateEntryInput,
  'resource.timesheets.entries.delete': ReviewDeleteEntryInput,
  'resource.timesheets.reserveBudget': ReserveBudgetInput,
};

const EXPECTED_NO_INPUT_PATTERNS = [
  'resource.ping',
  'resource.projectTypes.list',
  'resource.taskTypes.list',
] as const;

it('covers every message handler against explicit per-pattern @Payload and no-input inventory', () => {
  expect(findGatewayRpcIssues(controllers)).toEqual([]);

  const discovered = new Map<
    string,
    ReturnType<typeof readPayloadParams>
  >();
  for (const controller of controllers) {
    const prototype = controller.prototype as unknown as Record<string, object>;
    for (const methodName of Object.getOwnPropertyNames(prototype)) {
      if (methodName === 'constructor') continue;
      const handler = prototype[methodName];
      if (
        typeof handler !== 'function' ||
        Reflect.getMetadata(PATTERN_HANDLER_METADATA, handler) !==
          PatternHandler.MESSAGE
      )
        continue;
      const patterns = (Reflect.getMetadata(PATTERN_METADATA, handler) ??
        []) as string[];
      const payloadParams = readPayloadParams(prototype, methodName);
      for (const pattern of patterns) {
        expect(discovered.has(pattern)).toBe(false);
        discovered.set(pattern, payloadParams);
      }
    }
  }

  expect([...discovered.keys()].sort()).toEqual(
    [
      ...Object.keys(EXPECTED_INPUT_HANDLERS),
      ...EXPECTED_NO_INPUT_PATTERNS,
    ].sort(),
  );

  for (const [pattern, expectedDto] of Object.entries(
    EXPECTED_INPUT_HANDLERS,
  )) {
    const params = discovered.get(pattern) ?? [];
    expect({ pattern, count: params.length }).toEqual({ pattern, count: 1 });
    expect({
      pattern,
      data: params[0].data,
      metatype: params[0].metatype,
    }).toEqual({
      pattern,
      data: undefined,
      metatype: expectedDto,
    });
  }

  for (const pattern of EXPECTED_NO_INPUT_PATTERNS) {
    const params = discovered.get(pattern) ?? [];
    expect({ pattern, count: params.length }).toEqual({ pattern, count: 0 });
  }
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

it('rejects a MessagePattern with a non-class @Payload metatype during module instantiation', async () => {
  const { Controller, Module } = await import('@nestjs/common');
  const { MessagePattern, Payload } = await import('@nestjs/microservices');
  const { Test } = await import('@nestjs/testing');
  const { GatewayRpcModule } =
    await import('@lib-infrastructure/gateway-rpc/worker');
  @Controller()
  class InvalidPayloadController {
    @MessagePattern('invalid.payload')
    handle(@Payload() input: Record<string, unknown>) {
      return input;
    }
  }
  @Module({
    imports: [GatewayRpcModule.forRoot()],
    controllers: [InvalidPayloadController],
  })
  class FixtureModule {}
  await expect(
    Test.createTestingModule({
      imports: [FixtureModule],
    }).compile(),
  ).rejects.toThrow('invalid.payload');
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

it('rejects extra, unknown or null type fields', () => {
  const create = { code: 'BUG', name: 'Bug', color: 'err', icon: 'alert' };
  expect(parseGatewayInput(CreateTypeInput, create)).toEqual(create);
  for (const [dto, body] of [
    [CreateTypeInput, { ...create, active: false }],
    [CreateTypeInput, { ...create, color: 'red' }],
    [UpdateTypeInput, { id, version: 1, code: 'NEW' }],
    [UpdateTypeInput, { id, version: 1, name: null }],
    [SetTypeActiveInput, { id }],
  ] as const)
    expect(() => parseGatewayInput(dto, body)).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
});

it('takes a null, empty or 500-character type description, and no longer', () => {
  const create = { code: 'BUG', name: 'Bug', color: 'err', icon: 'alert' };
  for (const [dto, body] of [
    [CreateTypeInput, create],
    [UpdateTypeInput, { id, version: 1 }],
  ] as const) {
    for (const description of [null, '', 'x'.repeat(500)])
      expect(
        parseGatewayInput(dto, { ...body, description }),
      ).toHaveProperty('description', description);
    for (const description of ['x'.repeat(501), 5])
      expect(() => parseGatewayInput(dto, { ...body, description })).toThrow(
        expect.objectContaining({ details: { fields: ['description'] } }),
      );
  }
});
