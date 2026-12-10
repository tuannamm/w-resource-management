import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { ProjectRowData } from './resource-fact.events';
import type { ProjectManagerChangedPayload } from '../../application/ports/task-completion.ports';

export class ProjectManagerChangedData
  extends ProjectRowData
  implements ProjectManagerChangedPayload
{
  @IsUUID('4') declare projectId: string;
  @IsString() @Matches(/\S/) @MaxLength(200) declare projectName: string;
  @IsUUID('4') previousManagerId!: string;
  @IsUUID('4') declare managerId: string;
}

@IntegrationEvent({
  type: 'project',
  action: 'manager_changed',
  version: 1,
  data: ProjectManagerChangedData,
  activity: (d: ProjectManagerChangedData) => ({
    target: { type: 'project', id: d.projectId, label: d.projectName },
    scope: { projectId: d.projectId, label: d.projectName },
  }),
})
export class ProjectManagerChangedEvent extends BaseEvent<ProjectManagerChangedData> {}
