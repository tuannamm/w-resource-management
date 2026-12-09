import type {
  ProjectFacts,
  TimeEntry,
  Timesheet,
  TimesheetStatus,
} from '../../domain/time-tracking/time-tracking';
import type { Page, PageRequest } from '../ports/resource.ports';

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
export interface MyEntryPageFilter extends PageRequest {
  from: string;
  to: string;
}
export interface ProjectEntryPageFilter extends PageRequest {
  from: string;
  to: string;
  userId?: string;
}
export interface SheetFilter extends PageRequest {
  status?: TimesheetStatus;
  weekStart?: string;
  userId?: string;
}
export abstract class TimeTrackingRepository {
  abstract entry(id: string, userId: string): Promise<TimeEntry | null>;
  abstract entries(filter: EntryFilter): Promise<TimeEntry[]>;
  abstract listMyEntries(
    userId: string,
    filter: MyEntryPageFilter,
  ): Promise<Page<TimeEntry>>;
  abstract listProjectEntries(
    projectId: string,
    filter: ProjectEntryPageFilter,
  ): Promise<Page<TimeEntry>>;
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
  abstract sheets(filter: SheetFilter): Promise<Page<Timesheet>>;
  abstract saveSheet(sheet: Timesheet, expectedVersion: number): Promise<void>;
}

export abstract class IdGenerator {
  abstract next(): string;
}

export interface UserLabelSnapshot {
  readonly label: string | null;
  readonly profileVersion: number;
}

export abstract class UserLabelReaderPort {
  abstract readLabel(userId: string): Promise<string | null>;
  abstract readLabelSnapshot(userId: string): Promise<UserLabelSnapshot>;
}
