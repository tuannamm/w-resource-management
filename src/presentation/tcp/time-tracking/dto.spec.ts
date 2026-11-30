import 'reflect-metadata';
import {
  CreateTimeEntryDto,
  EntryRangeDto,
  ListTimesheetsDto,
  RejectDto,
  UpdateTimeEntryDto,
} from '../dto/time-tracking.dto';
import { parseGatewayInput } from '@lib-infrastructure/gateway-rpc/worker';
const dto = async <T extends object>(type: new () => T, data: unknown): Promise<T> => parseGatewayInput(type, data);
const id = '00000000-0000-4000-8000-000000000001';
it('validates create fields and accepts false', async () => {
  expect(
    await dto(CreateTimeEntryDto, {
      projectId: id,
      workDate: '2026-11-30',
      durationMinutes: 1,
      billable: false,
    }),
  ).toMatchObject({ billable: false });
});
it.each([
  'projectId',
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
it('uses pagination defaults and validates upper limit', async () => {
  expect(await dto(ListTimesheetsDto, {})).toMatchObject({
    page: 1,
    limit: 10,
  });
  expect(
    await dto(ListTimesheetsDto, { page: '2', limit: '100' }),
  ).toMatchObject({ page: 2, limit: 100 });
  await expect(dto(ListTimesheetsDto, { limit: '101' })).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
});
it.each(['', '   ', null])(
  'requires nonempty rejection reason %j',
  async (note) => {
    await expect(dto(RejectDto, { note })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  },
);
