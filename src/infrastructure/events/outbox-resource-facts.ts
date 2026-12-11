import type { EventBus } from '@nestjs/cqrs';
import type { UnitOfWork } from '@lib-infrastructure/database';
import type { ActivityBlock } from '@lib-infrastructure/core';
import type { Connection } from 'mongoose';
import type {
  ResourceFact,
  ResourceFactData,
  ResourceFactKey,
  ResourceFacts,
  TimeEntryFact,
} from '../../application/facts/resource-facts';
import { RESOURCE_FACT_EVENTS, truncateLabel } from './resource-fact.events';

const day = (date: string) => date.split('-').reverse().join('/');
const hours = (minutes: number) =>
  `${String(minutes / 60).replace('.', ',')} giờ`;

/** Approval stamps change no value a person would read in the activity log. */
function isStampOnly(data: TimeEntryFact): boolean {
  const { previous } = data;
  return (
    previous !== null &&
    previous.minutes === data.minutes &&
    previous.taskId === data.taskId &&
    previous.workDate === data.workDate
  );
}

export class OutboxResourceFacts implements ResourceFacts {
  constructor(
    private readonly events: Pick<EventBus, 'publish' | 'publishAll'>,
    private readonly connection: Connection,
    private readonly uow: Pick<UnitOfWork, 'currentSession'>,
  ) {}

  async publish<K extends ResourceFactKey>(
    key: K,
    data: ResourceFactData[K],
  ): Promise<void> {
    await this.events.publish(await this.event(key, data));
  }

  async publishAll(facts: readonly ResourceFact[]): Promise<void> {
    const events: object[] = [];
    // Sequential: one session cannot run parallel reads for the labels.
    for (const { key, data } of facts) events.push(await this.event(key, data));
    await this.events.publishAll(events);
  }

  private async event<K extends ResourceFactKey>(
    key: K,
    data: ResourceFactData[K],
  ): Promise<object> {
    const Fact = RESOURCE_FACT_EVENTS[key] as unknown as new (
      data: ResourceFactData[K],
    ) => object;
    const activity = await this.activity(key, data);
    const event = new Fact(data);
    return activity ? Object.assign(event, { activity }) : event;
  }

  private read(collection: string, id: string) {
    return this.connection
      .db!.collection<any>(collection)
      .findOne({ _id: id }, { session: this.uow.currentSession() });
  }

  /** Same block the other resource events carry; labels come from live rows. */
  private async activity(
    key: ResourceFactKey,
    data: ResourceFactData[ResourceFactKey],
  ): Promise<ActivityBlock | undefined> {
    if (key === 'project.budget_changed') return undefined;
    if (key.startsWith('time_entry.') && isStampOnly(data as TimeEntryFact))
      return undefined;
    // Catalog types belong to no project.
    if (!('projectId' in data))
      return {
        target: {
          type: key.split('.')[0],
          id: data.typeId,
          label: truncateLabel(data.name),
        },
      };
    const project = await this.read('projects', data.projectId);
    // Every label needs the project; without it the fact is still published.
    if (!project) return undefined;
    const scope = { projectId: data.projectId, label: project.name as string };
    const block = (type: string, id: string, label: string) => ({
      target: { type, id, label: truncateLabel(label) },
      scope,
    });
    const taskLabel = async (taskId: string) => {
      const task = await this.read('tasks', taskId);
      return task ? `${project.key}-${task.number} ${task.title}` : project.key;
    };
    if ('entryId' in data)
      return block(
        'time_entry',
        data.entryId,
        `${hours(data.minutes || (data.previous?.minutes ?? 0))} ngày ${day(data.workDate)} · ${await taskLabel(data.taskId)}`,
      );
    if ('timesheetId' in data)
      return block(
        'timesheet',
        data.timesheetId,
        `Timesheet ${project.name} tuần ${data.weekStart}`,
      );
    if ('taskId' in data)
      return block('task', data.taskId, await taskLabel(data.taskId));
    return block('project', data.projectId, project.name);
  }
}
