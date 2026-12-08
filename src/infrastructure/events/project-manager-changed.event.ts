import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import type { ProjectManagerChangedPayload } from '../../application/ports/task-completion.ports';

export class ProjectManagerChangedData implements ProjectManagerChangedPayload {
  @IsUUID('4') projectId!: string;
  @IsString() @Matches(/\S/) @MaxLength(200) projectName!: string;
  @IsUUID('4') previousManagerId!: string;
  @IsUUID('4') managerId!: string;
}

@IntegrationEvent({
  type: 'project',
  action: 'manager_changed',
  version: 1,
  data: ProjectManagerChangedData,
  approval: (d: ProjectManagerChangedData) => ({
    intent: 'reassign',
    scope: { projectId: d.projectId, label: d.projectName },
    approvers: [d.managerId],
  }),
  activity: (d: ProjectManagerChangedData) => ({
    target: { type: 'project', id: d.projectId, label: d.projectName },
    scope: { projectId: d.projectId, label: d.projectName },
  }),
})
export class ProjectManagerChangedEvent extends BaseEvent<ProjectManagerChangedData> {}
