import 'reflect-metadata';
import {
  CreateTimeEntryDto,
  EntryRangeDto,
  ListTimesheetsDto,
  UpdateTimeEntryDto,
} from '../dto/time-tracking.dto';
import { parseGatewayInput } from '@lib-infrastructure/gateway-rpc/worker';
const dto = async <T extends object>(type: new () => T, data: unknown): Promise<T> => parseGatewayInput(type, data);
const id = '00000000-0000-4000-8000-000000000001';
it('validates create fields and accepts false', async () => {
  expect(
    await dto(CreateTimeEntryDto, {
      projectId: id,
      taskId: id,
      workDate: '2026-11-30',
      durationMinutes: 15,
      billable: false,
    }),
  ).toMatchObject({ billable: false });
});
it.each([
  { durationMinutes: 20 },
  { durationMinutes: 1 },
  { durationMinutes: 0 },
  { durationMinutes: undefined },
  { taskId: undefined },
])('rejects create %j (task required, 15-minute steps)', async (override) => {
  await expect(
    dto(CreateTimeEntryDto, {
      projectId: id,
      taskId: id,
      workDate: '2026-11-30',
      durationMinutes: 15,
      ...override,
    }),
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
});
it.each([
  'taskId',
  'workDate',
  'durationMinutes',
  'note',
  'billable',
])('rejects explicit null for PATCH %s', async (field) => {
  await expect(
    dto(UpdateTimeEntryDto, { [field]: null }),
  ).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
    details: { fields: [field] },
  });
});
it('preserves omitted PATCH fields as absent', async () =>
  expect(await dto(UpdateTimeEntryDto, { note: 'changed' })).toEqual({
    note: 'changed',
  }));
it.each([
  { version: 1 },
  { projectId: id },
  { durationMinutes: 20 },
  { userId: id },
  { note: 'x'.repeat(501) },
  { durationMinutes: 0 },
  { durationMinutes: 1441 },
  { durationMinutes: 1.5 },
  { billable: 'false' },
  { workDate: '2026-02-30' },
  { workDate: '2026-11-30T00:00:00Z' },
  { taskId: 'invalid' },
])('rejects invalid PATCH %j', async (body) => {
  await expect(dto(UpdateTimeEntryDto, body)).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
});
it('rejects missing range fields, arrays and non-object payloads', async () => {
  for (const body of [
    {},
    { from: ['2026-11-30'], to: '2026-11-30' },
    [],
    null,
    'bad',
  ])
    await expect(dto(EntryRangeDto, body)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
});
it('uses pagination defaults and validates sort, limits, and cursor/anchor exclusivity', async () => {
  expect(await dto(ListTimesheetsDto, {})).toMatchObject({
    sort: 'weekStart',
    order: 'desc',
    limit: 10,
  });
  expect(
    await dto(ListTimesheetsDto, {
      sort: 'weekStart',
      order: 'asc',
      limit: '100',
      anchor: id,
    }),
  ).toMatchObject({ sort: 'weekStart', order: 'asc', limit: 100, anchor: id });
  await expect(dto(ListTimesheetsDto, { limit: '101' })).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
  await expect(dto(ListTimesheetsDto, { page: '2' })).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
  await expect(
    dto(ListTimesheetsDto, { sort: 'submittedAt' }),
  ).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
  await expect(
    dto(ListTimesheetsDto, { cursor: 'eyJ2IjoxfQ', anchor: id }),
  ).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
});
