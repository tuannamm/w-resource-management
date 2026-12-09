import { Controller, Inject } from '@nestjs/common';
import { Payload } from '@nestjs/microservices';
import {
  ConsumedEvent,
  type ConsumedEnvelope,
} from '@lib-infrastructure/events';
import { IsInt, IsOptional, IsString, Matches, Min } from 'class-validator';
import {
  noopListViewProjector,
  type ListViewProjector,
} from '../../application/ports/list-views.ports';
import { LIST_VIEW_PROJECTOR } from '../../bootstrap/tokens';

export class UserProfileUpdatedData {
  @IsString()
  @Matches(/\S/)
  userId!: string;

  @IsOptional()
  @IsString()
  displayName?: string;

  @IsString()
  @Matches(/\S/)
  username!: string;

  @IsInt()
  @Min(1)
  profileVersion!: number;
}

@Controller()
export class UserEventsController {
  constructor(
    @Inject(LIST_VIEW_PROJECTOR)
    private readonly listViews: ListViewProjector = noopListViewProjector,
  ) {}

  @ConsumedEvent({
    type: 'user',
    action: 'profile_updated',
    version: 1,
    data: UserProfileUpdatedData,
  })
  async onProfileUpdated(
    @Payload() event: ConsumedEnvelope<UserProfileUpdatedData>,
  ): Promise<void> {
    await this.listViews.onUserProfileUpdated({
      userId: event.data.userId,
      displayName: event.data.displayName,
      username: event.data.username,
      profileVersion: event.data.profileVersion,
    });
  }
}
