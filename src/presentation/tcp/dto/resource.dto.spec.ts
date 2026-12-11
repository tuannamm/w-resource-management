import 'reflect-metadata';
import {
  ProjectCreateDto,
  ProjectPatchDto,
  ProjectQueryDto,
} from './project.dto';
import { AssigneeDto, TaskCreateDto, TaskPatchDto } from './task.dto';
import { parseGatewayInput as parse } from '@lib-infrastructure/gateway-rpc/worker';

const userId = 'f15f2764-9776-4f15-a4b2-5c2fc6f19b18';
describe('resource DTO validation', () => {
  it('rejects unknown fields and reports their names', () => {
    expect(() =>
      parse(ProjectCreateDto, {
        key: 'PM',
        name: 'Name',
        managerId: userId,
        typeId: userId,
        extra: true,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { fields: ['extra'] },
      }),
    );
  });
  it('requires a UUID v4 typeId on project and task create', () => {
    for (const [dto, body] of [
      [ProjectCreateDto, { key: 'PM', name: 'Name', managerId: userId }],
      [TaskCreateDto, { title: 'Task' }],
    ] as const)
      for (const typeId of [undefined, null, 'x'])
        expect(() =>
          parse(dto, { ...body, ...(typeId === undefined ? {} : { typeId }) }),
        ).toThrow(
          expect.objectContaining({ details: { fields: ['typeId'] } }),
        );
  });
  it.each(['name', 'description', 'startDate', 'endDate', 'typeId', 'version'])(
    'rejects null in project patch %s',
    (field) => {
      expect(() => parse(ProjectPatchDto, { [field]: null })).toThrow(
        expect.objectContaining({ code: 'VALIDATION_ERROR' }),
      );
    },
  );
  it.each([
    'title',
    'description',
    'priority',
    'dueDate',
    'estimateMinutes',
    'labels',
    'typeId',
    'version',
  ])('rejects null in task patch %s', (field) => {
    expect(() => parse(TaskPatchDto, { [field]: null })).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  });
  const validProject = {
    key: 'PM',
    name: 'Project',
    managerId: userId,
    typeId: userId,
    startDate: '2026-02-28',
  };
  const validTask = {
    typeId: userId,
    title: 'Task',
    estimateMinutes: 100000,
    labels: ['backend'],
  };

  it.each([
    ['startDate', { startDate: '2026-02-30' }],
    ['key', { key: 'p' }],
    ['name', { name: '' }],
    ['managerId', { managerId: 'x' }],
  ] as const)(
    'rejects invalid project %s independently',
    (field, override) => {
      expect(() =>
        parse(ProjectCreateDto, { ...validProject, ...override }),
      ).toThrow(
        expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { fields: [field] },
        }),
      );
    },
  );

  it.each([
    ['estimateMinutes', { estimateMinutes: 100001 }],
    ['labels', { labels: [''] }],
  ] as const)('rejects invalid task %s independently', (field, override) => {
    expect(() =>
      parse(TaskCreateDto, { ...validTask, ...override }),
    ).toThrow(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { fields: [field] },
      }),
    );
  });

  it('accepts valid boundary project and task inputs', () => {
    expect(
      parse(ProjectCreateDto, {
        key: 'PM12345678',
        typeId: userId,
        name: 'a'.repeat(100),
        managerId: userId,
        startDate: '2024-02-29',
        endDate: '2026-12-31',
      }),
    ).toMatchObject({
      key: 'PM12345678',
      startDate: '2024-02-29',
      endDate: '2026-12-31',
    });
    expect(
      parse(TaskCreateDto, {
        title: 't'.repeat(200),
        typeId: userId,
        estimateMinutes: 100000,
        labels: Array.from({ length: 10 }, (_, i) => `l${i}_${'x'.repeat(27)}`),
      }),
    ).toMatchObject({ estimateMinutes: 100000 });
    expect(parse(TaskPatchDto, { labels: [] }).labels).toEqual([]);
  });
  it('requires assigneeId but accepts null to unassign', () => {
    expect(parse(AssigneeDto, { assigneeId: null }).assigneeId).toBeNull();
    expect(() => parse(AssigneeDto, {})).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  });
  it('defaults and validates cursor pagination', () => {
    expect(parse(ProjectQueryDto, {})).toMatchObject({
      sort: 'createdAt',
      order: 'desc',
      limit: 10,
    });
    expect(
      parse(ProjectQueryDto, {
        sort: 'name',
        order: 'asc',
        limit: '100',
        cursor: 'eyJ2IjoxfQ',
      }),
    ).toMatchObject({
      sort: 'name',
      order: 'asc',
      limit: 100,
      cursor: 'eyJ2IjoxfQ',
    });
    expect(parse(ProjectQueryDto, { anchor: userId })).toMatchObject({
      anchor: userId,
    });
    expect(() => parse(ProjectQueryDto, { limit: '101' })).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
    expect(() => parse(ProjectQueryDto, { page: '2' })).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
    expect(() => parse(ProjectQueryDto, { sort: 'unknown' })).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
    expect(() =>
      parse(ProjectQueryDto, { cursor: 'eyJ2IjoxfQ', anchor: userId }),
    ).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });
  it('validates quarter-hour budgetHours on ProjectCreateDto', () => {
    for (const budgetHours of [0.25, 1.5, 3, 1_000_000]) {
      expect(
        parse(ProjectCreateDto, { ...validProject, budgetHours }),
      ).toMatchObject({ budgetHours });
    }
    for (const budgetHours of [0, -1, 0.1, 1.3]) {
      expect(() =>
        parse(ProjectCreateDto, { ...validProject, budgetHours }),
      ).toThrow(
        expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { fields: ['budgetHours'] },
        }),
      );
    }
  });
});
