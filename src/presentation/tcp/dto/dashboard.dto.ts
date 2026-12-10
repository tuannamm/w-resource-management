import { OptionalField } from '@lib-infrastructure/gateway-rpc/worker';
import { IsIn, IsInt, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  MAX_SNAPSHOT_LIMIT,
  SNAPSHOT_KINDS,
  type SnapshotKind,
} from '../../../application/dashboard/snapshot';

export class DashboardSnapshotInput {
  @IsIn(SNAPSHOT_KINDS) kind!: SnapshotKind;
  @OptionalField() @IsString() @MaxLength(500) cursor?: string;
  @OptionalField() @IsInt() @Min(1) @Max(MAX_SNAPSHOT_LIMIT) limit?: number;
}
