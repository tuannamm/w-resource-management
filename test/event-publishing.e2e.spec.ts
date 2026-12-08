import { randomUUID } from 'node:crypto';
import { createConnection, type Connection } from 'mongoose';
import { startResourceStack } from './helpers/resource-stack';

const amqp = require('amqplib');

async function eventually<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
): Promise<T> {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await read();
    if (accept(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for event delivery');
}

it('requests review through the gateway, auto-approves as PM, and relays exactly one correlated task.completed envelope', async () => {
  const stack = await startResourceStack();
  let connection: Connection | undefined;
  let broker: any;
  try {
    connection = await createConnection(stack.mongoUri).asPromise();
    broker = await amqp.connect(stack.rabbitUri);
    const channel = await broker.createChannel();
    await channel.assertExchange(stack.exchange, 'topic', { durable: true });
    const { queue } = await channel.assertQueue('', { exclusive: true });
    await channel.bindQueue(queue, stack.exchange, 'task.*');
    const { request, users } = stack;
    const project = await request(
      'POST',
      '/projects',
      'senior',
      {
        key: 'EV3',
        name: 'Event publishing',
        managerId: users.senior.id,
      },
      201,
    );
    const task = await request(
      'POST',
      `/projects/${project.id}/tasks`,
      'senior',
      { title: 'Complete through gateway' },
      201,
    );
    await request('POST', `/tasks/${task.id}/status`, 'senior', {
      status: 'in_progress',
    });
    expect(
      await connection
        .collection('event_outbox')
        .countDocuments({ source: 'w-resource-management' }),
    ).toBe(0);
    const requestId = randomUUID();
    const submitted = await request(
      'POST',
      `/tasks/${task.id}/status`,
      'senior',
      { status: 'in_review' },
      200,
      undefined,
      { 'x-request-id': requestId },
    );
    expect(submitted.status).toBe('in_review');

    const completed = await eventually(
      () => request('GET', `/tasks/${task.id}`, 'senior'),
      (current) => current.status === 'done',
    );
    expect(completed.status).toBe('done');
    expect(completed.reviewedBy).toBe(users.senior.id);

    const observed: Array<{
      routingKey: string;
      version: number;
      body: { pattern: string; data: any };
    }> = [];
    await eventually(
      async () => {
        const msg = await channel.get(queue, { noAck: true });
        if (msg) {
          observed.push({
            routingKey: msg.fields.routingKey,
            version: msg.properties.headers['x-event-version'],
            body: JSON.parse(msg.content.toString()),
          });
        }
        return observed;
      },
      (items) =>
        items.some((item) => item.routingKey === 'task.review_requested') &&
        items.some((item) => item.routingKey === 'task.completed'),
    );

    const completedMsg = observed.find(
      (item) => item.routingKey === 'task.completed',
    )!;
    const rows = await connection
      .collection('event_outbox')
      .find({
        source: 'w-resource-management',
        routingKey: 'task.completed',
      })
      .toArray();
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row._id).toBe(row.envelope.id);
    expect(row.routingKey).toBe('task.completed');
    expect(row.envelope).toEqual({
      id: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
      type: 'task',
      action: 'completed',
      version: 1,
      source: 'w-resource-management',
      actor: { type: 'user', id: users.senior.id },
      activity: {
        target: { type: 'task', id: task.id, label: task.title },
        scope: { projectId: project.id, label: project.name },
      },
      correlationId: requestId,
      causationId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
      occurredAt: expect.stringMatching(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      ),
      data: {
        taskTitle: task.title,
        projectName: project.name,
        taskId: task.id,
        projectId: project.id,
        completedBy: users.senior.id,
        completedAt: completed.updatedAt,
      },
    });
    expect(completedMsg.routingKey).toBe('task.completed');
    expect(completedMsg.version).toBe(1);
    expect(completedMsg.body).toEqual({
      pattern: 'task.completed',
      data: row.envelope,
    });
    await eventually(
      () => connection!.collection('event_outbox').findOne({ _id: row._id }),
      (value) => value?.status === 'published',
    );
    await request('POST', `/tasks/${task.id}/status`, 'senior', {
      status: 'done',
    });
    expect(
      await connection.collection('event_outbox').countDocuments({
        source: 'w-resource-management',
        routingKey: 'task.completed',
      }),
    ).toBe(1);
    expect(await channel.get(queue, { noAck: true })).toBe(false);
  } finally {
    try {
      await broker?.close();
    } finally {
      try {
        await connection?.close();
      } finally {
        await stack.close();
      }
    }
  }
}, 180000);
