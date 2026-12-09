import 'reflect-metadata';
import {
  PATTERN_HANDLER_METADATA,
  PATTERN_METADATA,
} from '@nestjs/microservices/constants';
import { PatternHandler } from '@nestjs/microservices/enums/pattern-handler.enum';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { ConsumedEnvelope } from '@lib-infrastructure/events';
import type { ListViewProjector } from '../../application/ports/list-views.ports';
import {
  UserEventsController,
  UserProfileUpdatedData,
} from './user-events.controller';

describe('UserEventsController', () => {
  it('binds @ConsumedEvent pattern for user.profile_updated', () => {
    const prototype = UserEventsController.prototype;
    expect(
      Reflect.getMetadata(PATTERN_HANDLER_METADATA, prototype.onProfileUpdated),
    ).toBe(PatternHandler.EVENT);
    expect(
      Reflect.getMetadata(PATTERN_METADATA, prototype.onProfileUpdated),
    ).toEqual(['user.profile_updated']);
  });

  it('validates UserProfileUpdatedData with positive integer profileVersion and strips extra publisher fields', () => {
    const valid = plainToInstance(UserProfileUpdatedData, {
      userId: 'user-1',
      displayName: 'Alice Tran',
      username: 'alice',
      profileVersion: 3,
      extraField: 'ignored',
    });
    expect(
      validateSync(valid, {
        whitelist: true,
        forbidNonWhitelisted: false,
      }),
    ).toHaveLength(0);
    expect(valid).not.toHaveProperty('extraField');

    const fallbackAllowed = plainToInstance(UserProfileUpdatedData, {
      userId: 'user-1',
      username: 'alice',
      profileVersion: 1,
    });
    expect(
      validateSync(fallbackAllowed, {
        whitelist: true,
        forbidNonWhitelisted: false,
      }),
    ).toHaveLength(0);

    for (const bad of [
      { userId: ' ', username: '', profileVersion: 1 },
      { userId: 'user-1', username: 'alice' },
      { userId: 'user-1', username: 'alice', profileVersion: 0 },
      { userId: 'user-1', username: 'alice', profileVersion: -1 },
      { userId: 'user-1', username: 'alice', profileVersion: 1.5 },
    ]) {
      expect(
        validateSync(plainToInstance(UserProfileUpdatedData, bad), {
          whitelist: true,
          forbidNonWhitelisted: false,
        }).length,
      ).toBeGreaterThan(0);
    }
  });

  it('forwards valid profile_updated events with profileVersion', async () => {
    const onUserProfileUpdated = jest.fn(async () => undefined);
    const controller = new UserEventsController({
      onUserProfileUpdated,
    } as unknown as ListViewProjector);

    await controller.onProfileUpdated({
      id: 'ev-1',
      type: 'user',
      action: 'profile_updated',
      version: 1,
      source: 'w-identity',
      occurredAt: '2026-12-09T10:00:00.000Z',
      correlationId: 'corr-1',
      actor: { type: 'user', id: 'user-1' },
      data: {
        userId: 'user-1',
        displayName: 'Alice Tran',
        username: 'alice',
        profileVersion: 4,
      },
    } as ConsumedEnvelope<UserProfileUpdatedData>);

    expect(onUserProfileUpdated).toHaveBeenCalledWith({
      userId: 'user-1',
      displayName: 'Alice Tran',
      username: 'alice',
      profileVersion: 4,
    });
  });
});
