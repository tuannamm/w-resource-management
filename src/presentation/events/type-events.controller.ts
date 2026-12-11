import { Controller, Inject } from '@nestjs/common';
import { Payload } from '@nestjs/microservices';
import {
  ConsumedEvent,
  type ConsumedEnvelope,
} from '@lib-infrastructure/events';
import type { ListViewProjector } from '../../application/ports/list-views.ports';
import { LIST_VIEW_PROJECTOR } from '../../bootstrap/tokens';
import type { TypeKind } from '../../domain/type/type';
import { TypeFactData } from '../../infrastructure/events/resource-fact.events';

const consumed = (kind: TypeKind, action: string) =>
  ConsumedEvent({
    type: `${kind}_type`,
    action,
    version: 1,
    data: TypeFactData,
  });

/** The service consumes its own catalog events to refresh the list rows. */
@Controller()
export class TypeEventsController {
  constructor(
    @Inject(LIST_VIEW_PROJECTOR)
    private readonly listViews: ListViewProjector,
  ) {}

  private apply(kind: TypeKind, { data }: ConsumedEnvelope<TypeFactData>) {
    return this.listViews.onTypeChanged({ kind, ...data });
  }

  @consumed('project', 'updated')
  projectUpdated(@Payload() event: ConsumedEnvelope<TypeFactData>) {
    return this.apply('project', event);
  }
  @consumed('project', 'activated')
  projectActivated(@Payload() event: ConsumedEnvelope<TypeFactData>) {
    return this.apply('project', event);
  }
  @consumed('project', 'deactivated')
  projectDeactivated(@Payload() event: ConsumedEnvelope<TypeFactData>) {
    return this.apply('project', event);
  }
  @consumed('task', 'updated')
  taskUpdated(@Payload() event: ConsumedEnvelope<TypeFactData>) {
    return this.apply('task', event);
  }
  @consumed('task', 'activated')
  taskActivated(@Payload() event: ConsumedEnvelope<TypeFactData>) {
    return this.apply('task', event);
  }
  @consumed('task', 'deactivated')
  taskDeactivated(@Payload() event: ConsumedEnvelope<TypeFactData>) {
    return this.apply('task', event);
  }
}
