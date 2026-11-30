import type {
  ProjectFacts,
  TimeEntry,
  Timesheet,
  TimesheetStatus,
} from '../../domain/time-tracking/time-tracking';
export abstract class Clock {
  abstract now(): Date;
  abstract today(): string;
}
export abstract class ProjectFactsPort {
  abstract project(id: string): Promise<ProjectFacts | null>;
  abstract taskBelongsTo(taskId: string, projectId: string): Promise<boolean>;
}
export interface EntryFilter {
  userId?: string;
  projectId?: string;
  from: string;
  to: string;
}
export interface SheetFilter {
  status?: TimesheetStatus;
  weekStart?: string;
  userId?: string;
  page: number;
  limit: number;
}
export abstract class TimeTrackingRepository {
  abstract entry(id: string, userId: string): Promise<TimeEntry | null>;
  abstract entries(filter: EntryFilter): Promise<TimeEntry[]>;
  abstract idempotentEntry(
    userId: string,
    key: string,
  ): Promise<TimeEntry | null>;
  abstract createEntry(entry: TimeEntry): Promise<TimeEntry>;
  abstract updateEntry(entry: TimeEntry): Promise<void>;
  abstract deleteEntry(id: string, userId: string): Promise<void>;
  abstract sheetForWeek(
    userId: string,
    weekStart: string,
  ): Promise<Timesheet | null>;
  abstract sheet(id: string): Promise<Timesheet | null>;
  abstract sheets(
    filter: SheetFilter,
  ): Promise<{ items: Timesheet[]; total: number }>;
  abstract saveSheet(sheet: Timesheet, expectedVersion: number): Promise<void>;
}

export abstract class IdGenerator {
  abstract next(): string;
}
