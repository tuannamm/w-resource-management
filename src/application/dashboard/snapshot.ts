import { addDays, weekOf } from '../../domain/time-tracking/time-tracking';
import { ApplicationError } from '../errors/application-error';
import type { Clock } from '../time-tracking/ports';

export const SNAPSHOT_KINDS = [
  'projects',
  'tasks',
  'timeEntries',
  'timesheets',
] as const;
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number];
export const DEFAULT_SNAPSHOT_LIMIT = 100;
export const MAX_SNAPSHOT_LIMIT = 500;
/** Weeks before the current ISO week that the time entry snapshot covers. */
export const SNAPSHOT_WEEKS_BACK = 12;

export interface SnapshotPage {
  items: object[];
  nextCursor: string | null;
}
export interface SnapshotWindow {
  from: string;
  to: string;
}
/** Keyset pages over indexed fields; `cursor` is opaque to callers. */
export abstract class DashboardSnapshotReader {
  abstract page(
    kind: SnapshotKind,
    cursor: string | undefined,
    limit: number,
    window: SnapshotWindow,
  ): Promise<SnapshotPage>;
}

export class DashboardSnapshotHandler {
  constructor(
    private readonly reader: DashboardSnapshotReader,
    private readonly clock: Clock,
    private readonly callers: ReadonlySet<string>,
  ) {}
  async execute(
    callerId: string,
    input: { kind: SnapshotKind; cursor?: string; limit?: number },
  ) {
    if (!this.callers.has(callerId))
      throw new ApplicationError('FORBIDDEN', 'Caller is not allowed');
    const asOf = this.clock.now().toISOString();
    const monday = weekOf(this.clock.today());
    const limit = input.limit ?? DEFAULT_SNAPSHOT_LIMIT;
    const { items, nextCursor } = await this.reader.page(
      input.kind,
      input.cursor,
      limit,
      {
        from: addDays(monday, -7 * SNAPSHOT_WEEKS_BACK),
        to: addDays(monday, 6),
      },
    );
    // Forward-only walk: the standard pageInfo shape with no way back.
    const pageInfo = {
      limit,
      hasNext: nextCursor !== null,
      hasPrev: false,
      nextCursor,
      prevCursor: null,
    };
    return { items, pageInfo, asOf };
  }
}
