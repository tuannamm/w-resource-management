import {
  IsISO8601,
  IsIn,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  CursorPageQuery,
  IsUuidV4,
  OptionalField,
} from '@lib-infrastructure/gateway-rpc/worker';
import { defineListSpec } from '@lib-infrastructure/pagination';
export const activitiesSpec = defineListSpec({
  name: 'activities',
  sortable: { occurredAt: { field: 'occurredAt', type: 'date' } },
  defaultSort: { by: 'occurredAt', order: 'desc' },
  limit: { default: 20, max: 100 },
  filters: [
    'projectId',
    'actorId',
    'targetType',
    'targetId',
    'type',
    'action',
    'kind',
    'from',
    'to',
  ],
});
export class ListProjectActivitiesInput extends CursorPageQuery(
  activitiesSpec,
) {
  @IsUuidV4() projectId!: string;
  @OptionalField() @IsString() @Matches(/\S/) @MaxLength(255) actorId?: string;
  @ValidateIf((o) => o.targetId !== undefined || o.targetType !== undefined)
  @IsString()
  @Matches(/\S/)
  @MaxLength(255)
  targetType?: string;
  @OptionalField() @IsString() @Matches(/\S/) @MaxLength(255) targetId?: string;
  @OptionalField() @IsString() @Matches(/\S/) @MaxLength(255) type?: string;
  @OptionalField() @IsString() @Matches(/\S/) @MaxLength(255) action?: string;
  @OptionalField() @IsISO8601({ strict: true }) from?: string;
  @OptionalField() @IsISO8601({ strict: true }) to?: string;
  @OptionalField() @IsIn(['desc']) declare order: 'desc';
}
