import 'reflect-metadata';
import { getMetadataStorage } from 'class-validator';
import { parseGatewayInput as parse } from '@lib-infrastructure/gateway-rpc/worker';
import type { GatewayActor } from '@lib-infrastructure/gateway-rpc';
import { TaskAttachmentController } from '../task-attachment.controller';
import {
  ConfirmTaskAttachmentInput,
  DeleteTaskAttachmentInput,
  GetTaskAttachmentUrlInput,
  ListTaskAttachmentsInput,
  PrepareTaskAttachmentInput,
} from './task-attachment.dto';

const taskId = 'f15f2764-9776-4f15-a4b2-5c2fc6f19b18';
const fileId = 'a15f2764-9776-4f15-a4b2-5c2fc6f19b19';

describe('task attachment DTO validation', () => {
  it('declares validators for every DTO field', () => {
    for (const dto of [
      PrepareTaskAttachmentInput,
      ConfirmTaskAttachmentInput,
      ListTaskAttachmentsInput,
      GetTaskAttachmentUrlInput,
      DeleteTaskAttachmentInput,
    ]) {
      const fields = Object.keys(new dto());
      const validated = new Set(
        getMetadataStorage()
          .getTargetValidationMetadatas(dto, '', false, false)
          .map((entry) => entry.propertyName),
      );
      expect({
        dto: dto.name,
        missing: fields.filter((field) => !validated.has(field)),
      }).toEqual({ dto: dto.name, missing: [] });
    }
  });

  it('accepts valid PrepareTaskAttachmentInput boundaries including >25 MB positive integers', () => {
    expect(
      parse(PrepareTaskAttachmentInput, {
        taskId,
        fileName: 'a',
        mimeType: 'application/pdf',
        sizeBytes: 1,
      }),
    ).toEqual({
      taskId,
      fileName: 'a',
      mimeType: 'application/pdf',
      sizeBytes: 1,
    });

    expect(
      parse(PrepareTaskAttachmentInput, {
        taskId,
        fileName: '  fm-doc.pdf  ',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
      }),
    ).toMatchObject({ fileName: 'fm-doc.pdf' });

    expect(
      parse(PrepareTaskAttachmentInput, {
        taskId,
        fileName: '  ' + 'x'.repeat(255) + '  ',
        mimeType: 'application/octet-stream',
        sizeBytes: 50 * 1024 * 1024,
      }),
    ).toMatchObject({
      fileName: 'x'.repeat(255),
      sizeBytes: 50 * 1024 * 1024,
    });

    const vn255 = 'Báo-cáo-' + 'ệ'.repeat(80) + '1.pdf';
    expect(Buffer.byteLength(vn255, 'utf8')).toBe(255);

    for (const fileName of [
      vn255,
      '.gitignore',
      '...',
      'fm..report.pdf',
      'ệ'.repeat(85),
      '😀'.repeat(63),
      'Báo cáo tháng 12.pdf',
    ]) {
      expect(
        parse(PrepareTaskAttachmentInput, {
          taskId,
          fileName,
          mimeType: 'application/pdf',
          sizeBytes: 128,
        }),
      ).toMatchObject({ fileName });
    }
  });

  const vn256 = 'Báo-cáo-' + 'ệ'.repeat(80) + '12.pdf';

  it.each([
    ['taskId', { taskId: 'not-a-uuid' }],
    ['fileName', { fileName: '' }],
    ['fileName', { fileName: '   ' }],
    ['fileName', { fileName: '.' }],
    ['fileName', { fileName: '..' }],
    ['fileName', { fileName: ' . ' }],
    ['fileName', { fileName: ' .. ' }],
    ['fileName', { fileName: 'a/b.pdf' }],
    ['fileName', { fileName: 'a\\b.pdf' }],
    ['fileName', { fileName: '/' }],
    ['fileName', { fileName: '\\' }],
    ['fileName', { fileName: '  dir/file.pdf  ' }],
    ['fileName', { fileName: 'dir\\file.pdf' }],
    ['fileName', { fileName: 'x'.repeat(256) }],
    ['fileName', { fileName: vn256 }],
    ['fileName', { fileName: 'ệ'.repeat(86) }],
    ['fileName', { fileName: '😀'.repeat(64) }],
    ['fileName', { fileName: 'fm\u0000.pdf' }],
    ['fileName', { fileName: 'fm\n.pdf' }],
    ['fileName', { fileName: 'fm\r.pdf' }],
    ['fileName', { fileName: 'fm\t.pdf' }],
    ['fileName', { fileName: '\nfm.pdf' }],
    ['fileName', { fileName: 'fm.pdf\r' }],
    ['fileName', { fileName: 'fm\u007f.pdf' }],
    ['fileName', { fileName: 'fm\u009f.pdf' }],
    ['fileName', { fileName: 'fm\u202epdf' }],
    ['fileName', { fileName: 123 }],
    ['mimeType', { mimeType: '' }],
    ['mimeType', { mimeType: '   ' }],
    ['mimeType', { mimeType: 'x'.repeat(256) }],
    ['sizeBytes', { sizeBytes: 0 }],
    ['sizeBytes', { sizeBytes: -10 }],
    ['sizeBytes', { sizeBytes: 12.5 }],
    ['sizeBytes', { sizeBytes: '1024' }],
  ])(
    'rejects invalid %s on PrepareTaskAttachmentInput',
    (field, override) => {
      expect(() =>
        parse(PrepareTaskAttachmentInput, {
          taskId,
          fileName: 'fm-doc.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 1024,
          ...override,
        }),
      ).toThrow(
        expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { fields: [field] },
        }),
      );
    },
  );

  it('validates disposition enum on GetTaskAttachmentUrlInput', () => {
    expect(
      parse(GetTaskAttachmentUrlInput, { taskId, fileId }),
    ).toEqual({ taskId, fileId });
    expect(
      parse(GetTaskAttachmentUrlInput, {
        taskId,
        fileId,
        disposition: 'attachment',
      }),
    ).toEqual({ taskId, fileId, disposition: 'attachment' });
    expect(
      parse(GetTaskAttachmentUrlInput, {
        taskId,
        fileId,
        disposition: 'inline',
      }),
    ).toEqual({ taskId, fileId, disposition: 'inline' });

    for (const disposition of ['preview', '', null, ['inline']]) {
      expect(() =>
        parse(GetTaskAttachmentUrlInput, { taskId, fileId, disposition }),
      ).toThrow(
        expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { fields: ['disposition'] },
        }),
      );
    }
  });

  it('rejects unknown fields and invalid UUIDs on confirm, list, url, and delete inputs', () => {
    expect(() =>
      parse(ListTaskAttachmentsInput, { taskId, extra: true }),
    ).toThrow(expect.objectContaining({ details: { fields: ['extra'] } }));

    for (const dto of [
      ConfirmTaskAttachmentInput,
      GetTaskAttachmentUrlInput,
      DeleteTaskAttachmentInput,
    ]) {
      expect(parse(dto, { taskId, fileId })).toEqual({ taskId, fileId });
      expect(() => parse(dto, { taskId, fileId: 'bad-id' })).toThrow(
        expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { fields: ['fileId'] },
        }),
      );
      expect(() => parse(dto, { taskId: 'bad-id', fileId })).toThrow(
        expect.objectContaining({
          code: 'VALIDATION_ERROR',
          details: { fields: ['taskId'] },
        }),
      );
    }
  });
});

describe('TaskAttachmentController', () => {
  it('delegates all 5 RPC patterns to TaskAttachmentHandler and defaults disposition to attachment', async () => {
    const handler = {
      prepare: jest.fn(async () => ({ fileId })),
      confirm: jest.fn(async () => ({ fileId })),
      list: jest.fn(async () => ({
        items: [],
        limits: {
          maxSizeBytes: 26214400,
          maxFilesPerOwner: 50,
          allowedMimeTypes: ['application/pdf'],
          inlineMimeTypes: [],
        },
      })),
      downloadUrl: jest.fn(async () => ({ url: 'https://example.com', expiresAt: 'now' })),
      delete: jest.fn(async () => null),
    };
    const controller = new TaskAttachmentController(handler as never);
    const actor: GatewayActor = { userId: 'fm-user', permissions: new Set() };

    await controller.prepare(
      {
        taskId,
        fileName: 'fm-doc.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 512,
      },
      actor,
    );
    expect(handler.prepare).toHaveBeenCalledWith(actor, taskId, {
      fileName: 'fm-doc.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 512,
    });

    await controller.confirm({ taskId, fileId }, actor);
    expect(handler.confirm).toHaveBeenCalledWith(actor, taskId, fileId);

    await controller.list({ taskId }, actor);
    expect(handler.list).toHaveBeenCalledWith(actor, taskId);

    await controller.url({ taskId, fileId }, actor);
    expect(handler.downloadUrl).toHaveBeenCalledWith(
      actor,
      taskId,
      fileId,
      'attachment',
    );

    await controller.url({ taskId, fileId, disposition: 'inline' }, actor);
    expect(handler.downloadUrl).toHaveBeenCalledWith(
      actor,
      taskId,
      fileId,
      'inline',
    );

    await controller.delete({ taskId, fileId }, actor);
    expect(handler.delete).toHaveBeenCalledWith(actor, taskId, fileId);
  });
});
