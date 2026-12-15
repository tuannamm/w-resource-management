import { Transform } from 'class-transformer';
import { IsInt, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  IsUuidV4,
  IsNonBlank,
  OptionalField,
} from '@lib-infrastructure/gateway-rpc/worker';
export class ListTaskCommentsInput {
  @IsUuidV4() taskId!: string;
  @OptionalField() @IsString() @MaxLength(512) cursor?: string;
  @OptionalField()
  @Transform(({ value }) =>
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
export class AddTaskCommentInput {
  @IsUuidV4() taskId!: string;
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNonBlank()
  @MaxLength(5000)
  body!: string;
}
export class DeleteTaskCommentInput {
  @IsUuidV4() taskId!: string;
  @IsUuidV4() commentId!: string;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) version!: number;
}
export class EditTaskCommentInput extends DeleteTaskCommentInput {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNonBlank()
  @MaxLength(5000)
  body!: string;
}
