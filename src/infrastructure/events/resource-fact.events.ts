import { MAX_ACTIVITY_LABEL_LENGTH } from '@lib-infrastructure/core';
import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import type {
  ResourceFactData,
  ResourceFactKey,
} from '../../application/facts/resource-facts';
import type { ProjectStatus } from '../../domain/project/project';

/** @IsOptional lets the contract's explicit nulls through. */
export class ProjectRowData {
  @IsString() @IsNotEmpty() projectId!: string;
  @IsString() @IsNotEmpty() projectName!: string;
  @IsString() @IsNotEmpty() key!: string;
  @IsString() @IsNotEmpty() status!: ProjectStatus;
  @IsString() @IsNotEmpty() managerId!: string;
  @IsArray() @IsString({ each: true }) memberIds!: string[];
  @IsOptional() @IsInt() budgetMinutes!: number | null;
  @IsOptional() @IsString() submittedAt!: string | null;
  @IsInt() @Min(1) entityVersion!: number;
}
export class ProjectMemberRemovedData extends ProjectRowData {
  @IsString() @IsNotEmpty() userId!: string;
}
export class ProjectBudgetChangedData {
  @IsString() @IsNotEmpty() projectId!: string;
  @IsOptional() @IsInt() budgetMinutes!: number | null;
  @IsInt() consumedMinutes!: number;
  @IsInt() reservedMinutes!: number;
  @IsInt() @Min(1) budgetSeq!: number;
}
export class TaskRowData {
  @IsString() @IsNotEmpty() taskId!: string;
  @IsString() @IsNotEmpty() projectId!: string;
  @IsString() @IsNotEmpty() status!: string;
  @IsOptional() @IsString() assigneeId!: string | null;
  @IsInt() @Min(1) entityVersion!: number;
}
export class TaskStatusChangedData extends TaskRowData {
  @IsString() @IsNotEmpty() from!: string;
  @IsString() @IsNotEmpty() to!: string;
}
export class TaskAssigneeChangedData extends TaskRowData {
  @IsOptional() @IsString() previousAssigneeId!: string | null;
}
export class TimeEntryData {
  @IsString() @IsNotEmpty() entryId!: string;
  @IsString() @IsNotEmpty() projectId!: string;
  @IsString() @IsNotEmpty() taskId!: string;
  @IsString() @IsNotEmpty() userId!: string;
  @IsString() @IsNotEmpty() workDate!: string;
  @IsString() @IsNotEmpty() weekStart!: string;
  @IsInt() @Min(0) minutes!: number;
  @IsOptional() @IsInt() @Min(0) approvedMinutes!: number | null;
  @IsOptional() @IsObject() previous!: object | null;
  @IsInt() @Min(1) entityVersion!: number;
}
export class TimesheetDecidedData {
  @IsString() @IsNotEmpty() timesheetId!: string;
  @IsString() @IsNotEmpty() projectId!: string;
  @IsString() @IsNotEmpty() weekStart!: string;
  @IsString() @IsNotEmpty() status!: string;
  @IsInt() @Min(1) entityVersion!: number;
}

function fact<K extends ResourceFactKey>(key: K, data: new () => object) {
  const [type, action] = key.split('.');
  class Fact extends BaseEvent<ResourceFactData[K]> {}
  Object.defineProperty(Fact, 'name', { value: `ResourceFact(${key})` });
  IntegrationEvent({ type, action, version: 1, data })(Fact);
  return Fact;
}

export const RESOURCE_FACT_DATA: Record<ResourceFactKey, new () => object> = {
  'project.created': ProjectRowData,
  'project.updated': ProjectRowData,
  'project.archived': ProjectRowData,
  'project.restored': ProjectRowData,
  'project.deleted': ProjectRowData,
  'project.member_removed': ProjectMemberRemovedData,
  'project.budget_changed': ProjectBudgetChangedData,
  'task.created': TaskRowData,
  'task.status_changed': TaskStatusChangedData,
  'task.assignee_changed': TaskAssigneeChangedData,
  'task.deleted': TaskRowData,
  'time_entry.created': TimeEntryData,
  'time_entry.updated': TimeEntryData,
  'time_entry.deleted': TimeEntryData,
  'timesheet.approved': TimesheetDecidedData,
  'timesheet.rejected': TimesheetDecidedData,
};

export const RESOURCE_FACT_EVENTS = Object.fromEntries(
  Object.entries(RESOURCE_FACT_DATA).map(([key, data]) => [
    key,
    fact(key as ResourceFactKey, data),
  ]),
) as Record<ResourceFactKey, ReturnType<typeof fact>>;

export const truncateLabel = (label: string) =>
  label.slice(0, MAX_ACTIVITY_LABEL_LENGTH);
