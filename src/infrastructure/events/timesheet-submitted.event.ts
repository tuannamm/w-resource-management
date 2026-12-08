import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import {
  IsDateString,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import type { TimesheetSubmittedPayload } from '../../application/ports/task-completion.ports';

export const MAX_TIMESHEET_USER_LABEL_LENGTH = 170;

export function timesheetSubjectLabel(
  userLabel: string,
  weekStart: string,
): string {
  return `Timesheet ${userLabel} tuần ${weekStart}`;
}

export class TimesheetSubmittedData implements TimesheetSubmittedPayload {
  @IsUUID('4') timesheetId!: string;
  @IsUUID('4') userId!: string;
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  weekStart!: string;
  @IsString()
  @Matches(/\S/)
  @MaxLength(MAX_TIMESHEET_USER_LABEL_LENGTH)
  userLabel!: string;
}

@IntegrationEvent({
  type: 'timesheet',
  action: 'submitted',
  version: 1,
  data: TimesheetSubmittedData,
  approval: (d: TimesheetSubmittedData) => ({
    intent: 'request',
    subject: {
      type: 'timesheet',
      id: d.timesheetId,
      label: timesheetSubjectLabel(d.userLabel, d.weekStart),
    },
    approvers: [],
  }),
  activity: (d: TimesheetSubmittedData) => ({
    target: {
      type: 'timesheet',
      id: d.timesheetId,
      label: timesheetSubjectLabel(d.userLabel, d.weekStart),
    },
  }),
})
export class TimesheetSubmittedEvent extends BaseEvent<TimesheetSubmittedData> {}
