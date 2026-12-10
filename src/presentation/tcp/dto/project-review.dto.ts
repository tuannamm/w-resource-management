import {
  CursorPageQuery,
  IsUuidV4,
  OptionalField,
} from '@lib-infrastructure/gateway-rpc/worker';
import {
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsInt,
  IsString,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { timeEntryListSpec } from '../../../bootstrap/list-specs';
import { ReviewEntryDto, UpdateTimeEntryDto } from './time-tracking.dto';

export class SubmitProjectInput {
  @IsUuidV4() projectId!: string;
}
export class ProjectReadinessInput extends SubmitProjectInput {}
export class ProjectReviewInput extends CursorPageQuery(timeEntryListSpec) {
  @IsUuidV4() projectId!: string;
  @OptionalField() @IsUuidV4() userId?: string;
  @OptionalField() @IsUuidV4() taskId?: string;
  @OptionalField()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  weekStart?: string;
  // A query string: "false" must not be coerced by truthiness.
  @OptionalField()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  includeDeleted?: boolean;
}
export class ProjectReviewAddInput extends ReviewEntryDto {
  @IsUuidV4() projectId!: string;
  @IsInt() @Min(1) reviewRound!: number;
  /** Project version for adds; entry version for updates and deletes. */
  @IsInt() @Min(1) version!: number;
}
export class ProjectReviewUpdateInput extends UpdateTimeEntryDto {
  @IsUuidV4() projectId!: string;
  @IsUuidV4() entryId!: string;
  @IsInt() @Min(1) reviewRound!: number;
  @IsInt() @Min(1) version!: number;
}
export class ProjectReviewDeleteInput {
  @IsUuidV4() projectId!: string;
  @IsUuidV4() entryId!: string;
  // DELETE carries these in the query string, so they arrive as strings.
  @Type(() => Number) @IsInt() @Min(1) reviewRound!: number;
  @Type(() => Number) @IsInt() @Min(1) version!: number;
}
export class ProjectBudgetSubject {
  @IsIn(['project']) type!: 'project';
  @IsUuidV4() id!: string;
}
export class ProjectReserveBudgetInput {
  @IsDefined()
  @ValidateNested()
  @Type(() => ProjectBudgetSubject)
  subject!: ProjectBudgetSubject;
  @IsString() @Matches(/\S/) @MaxLength(200) deciderId!: string;
}
