import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  type ValidationOptions,
} from 'class-validator';
import {
  IsNonBlank,
  IsUuidV4,
  OptionalField,
} from '@lib-infrastructure/gateway-rpc/worker';

function IsValidFileName(options?: ValidationOptions): PropertyDecorator {
  return (target, property) =>
    registerDecorator({
      name: 'isValidFileName',
      target: target.constructor,
      propertyName: String(property),
      options,
      validator: {
        validate: (value: unknown) => {
          if (typeof value !== 'string') return false;
          if (/\p{C}/u.test(value) || /[\\/]/.test(value)) return false;
          const trimmed = value.trim();
          if (trimmed === '.' || trimmed === '..') return false;
          const bytes = Buffer.byteLength(trimmed, 'utf8');
          return bytes >= 1 && bytes <= 255;
        },
      },
    });
}

export const ATTACHMENT_DISPOSITIONS = ['attachment', 'inline'] as const;

export class PrepareTaskAttachmentInput {
  @IsUuidV4() taskId: string;
  @Transform(({ value }) =>
    typeof value === 'string' && !/\p{C}/u.test(value) ? value.trim() : value,
  )
  @IsString()
  @IsValidFileName()
  fileName: string;
  @IsString() @IsNonBlank() @MaxLength(255) mimeType: string;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) sizeBytes: number;
}

export class ConfirmTaskAttachmentInput {
  @IsUuidV4() taskId: string;
  @IsUuidV4() fileId: string;
}

export class ListTaskAttachmentsInput {
  @IsUuidV4() taskId: string;
}

export class GetTaskAttachmentUrlInput {
  @IsUuidV4() taskId: string;
  @IsUuidV4() fileId: string;
  @OptionalField()
  @IsIn(ATTACHMENT_DISPOSITIONS)
  disposition?: (typeof ATTACHMENT_DISPOSITIONS)[number];
}

export class DeleteTaskAttachmentInput {
  @IsUuidV4() taskId: string;
  @IsUuidV4() fileId: string;
}
