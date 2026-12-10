import { BaseEvent, IntegrationEvent } from '@lib-infrastructure/events';
import { IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { ProjectRowData } from './resource-fact.events';
import type { ProjectMemberAddedPayload } from '../../application/ports/task-completion.ports';

export class ProjectMemberAddedData
  extends ProjectRowData
  implements ProjectMemberAddedPayload
{
  @IsUUID('4') declare projectId: string;
  @IsString() @Matches(/\S/) @MaxLength(200) declare projectName: string;
  @IsUUID('4') userId!: string;
}

@IntegrationEvent({
  type: 'project',
  action: 'member_added',
  version: 1,
  data: ProjectMemberAddedData,
  activity: (d: ProjectMemberAddedData) => ({
    target: { type: 'project', id: d.projectId, label: d.projectName },
    scope: { projectId: d.projectId, label: d.projectName },
  }),
})
export class ProjectMemberAddedEvent extends BaseEvent<ProjectMemberAddedData> {}
