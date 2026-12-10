import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import {
  IsDateString,
  IsInt,
  Min,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import type { TimesheetSubmittedPayload } from '../../application/ports/task-completion.ports';

export function timesheetSubjectLabel(
  projectName: string,
  weekStart: string,
): string {
  return `Timesheet ${projectName} tuần ${weekStart}`;
}

export class TimesheetSubmittedData implements TimesheetSubmittedPayload {
  @IsUUID('4') timesheetId!: string;
  @IsUUID('4') projectId!: string;
  @IsString() @Matches(/\S/) @MaxLength(100) projectName!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  weekStart!: string;
  @IsUUID('4') submittedBy!: string;
  @IsInt() @Min(1) entityVersion!: number;
}

@IntegrationEvent({
  type: 'timesheet',
  action: 'submitted',
  version: 1,
  data: TimesheetSubmittedData,
  activity: (d: TimesheetSubmittedData) => ({
    target: {
      type: 'timesheet',
      id: d.timesheetId,
      label: timesheetSubjectLabel(d.projectName, d.weekStart),
    },
    scope: { projectId: d.projectId, label: d.projectName },
  }),
})
export class TimesheetSubmittedEvent extends BaseEvent<TimesheetSubmittedData> {}
