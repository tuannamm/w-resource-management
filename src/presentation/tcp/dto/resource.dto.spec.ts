import 'reflect-metadata';
import {
  ProjectCreateDto,
  ProjectPatchDto,
  ProjectQueryDto,
} from './project.dto';
import { AssigneeDto, TaskCreateDto, TaskPatchDto } from './task.dto';
import { parse } from './validation';

const userId = 'f15f2764-9776-4f15-a4b2-5c2fc6f19b18';
describe('resource DTO validation', () => {
  it('rejects unknown fields and reports their names', () => {
    expect(() =>
      parse(ProjectCreateDto, {
        key: 'PM',
        name: 'Name',
        managerId: userId,
        extra: true,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'VALIDATION_ERROR',
        details: { fields: ['extra'] },
      }),
    );
  });
  it.each(['name', 'description', 'startDate', 'endDate', 'version'])(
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
    'version',
  ])('rejects null in task patch %s', (field) => {
    expect(() => parse(TaskPatchDto, { [field]: null })).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  });
  it('validates real dates, bounds and UUIDs', () => {
    expect(() =>
      parse(ProjectCreateDto, {
        key: 'p',
        name: '',
        managerId: 'x',
        startDate: '2026-02-30',
      }),
    ).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(() =>
      parse(TaskCreateDto, {
        title: 'x',
        estimateMinutes: 100001,
        labels: [''],
      }),
    ).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(parse(TaskPatchDto, { labels: [] }).labels).toEqual([]);
  });
  it('requires assigneeId but accepts null to unassign', () => {
    expect(parse(AssigneeDto, { assigneeId: null }).assigneeId).toBeNull();
    expect(() => parse(AssigneeDto, {})).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  });
  it('defaults and limits pagination', () => {
    expect(parse(ProjectQueryDto, {})).toMatchObject({ page: 1, limit: 10 });
    expect(parse(ProjectQueryDto, { page: '2', limit: '100' })).toMatchObject({
      page: 2,
      limit: 100,
    });
    expect(() => parse(ProjectQueryDto, { limit: '101' })).toThrow(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  });
});
