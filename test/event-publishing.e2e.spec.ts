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

it('completes a task through the gateway and relays exactly one correlated task.completed envelope', async () => {
  const stack = await startResourceStack();
  let connection: Connection | undefined;
  let broker: any;
  try {
    connection = await createConnection(stack.mongoUri).asPromise();
    broker = await amqp.connect(process.env.RESOURCE_E2E_RABBITMQ_URI);
    const channel = await broker.createChannel();
    await channel.assertExchange('pm.events', 'topic', { durable: true });
    const { queue } = await channel.assertQueue('', { exclusive: true });
    await channel.bindQueue(queue, 'pm.events', '#');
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
    for (const status of ['in_progress', 'in_review'])
      await request('POST', `/tasks/${task.id}/status`, 'senior', { status });
    expect(
      await connection
        .collection('event_outbox')
        .countDocuments({ source: 'w-resource-management' }),
    ).toBe(0);
    const requestId = randomUUID();
    const completed = await request(
      'POST',
      `/tasks/${task.id}/status`,
      'senior',
      { status: 'done' },
      200,
      undefined,
      { 'x-request-id': requestId },
    );
    expect(completed.status).toBe('done');
    const message = await eventually(
      () => channel.get(queue, { noAck: true }),
      Boolean,
    );
    const rows = await connection
      .collection('event_outbox')
      .find({ source: 'w-resource-management' })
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
    expect(message.fields.routingKey).toBe('task.completed');
    expect(message.properties.headers['x-event-version']).toBe(1);
    expect(JSON.parse(message.content.toString())).toEqual({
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
      await connection
        .collection('event_outbox')
        .countDocuments({ source: 'w-resource-management' }),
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
