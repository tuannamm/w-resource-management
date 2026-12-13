export interface TaskDueSoonPayload {
  readonly taskId: string;
  readonly taskKey: string;
  readonly title: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly dueDate: string;
  readonly daysLeft: number;
  readonly assigneeId: string | null;
  readonly managerId: string | null;
}

export interface DueSoonCandidateTask {
  readonly id: string;
  readonly projectId: string;
  readonly number: number;
  readonly title: string;
  readonly status: string;
  readonly dueDate: string | null;
  readonly assigneeId: string | null;
  readonly deletedAt: string | null;
  readonly version?: number;
  readonly updatedAt?: string | null;
}

export interface DueSoonProjectInfo {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly status: string;
  readonly managerId: string | null;
  readonly deletedAt: string | null;
  readonly version?: number;
  readonly managerLockSeq?: number;
  readonly writeLockSeq?: number;
}

export interface DueSoonTaskReader {
  findDueBatch(
    dueDate: string,
    limit: number,
    afterTaskId?: string,
  ): Promise<readonly DueSoonCandidateTask[]>;
  findTasksByIds(
    taskIds: readonly string[],
  ): Promise<readonly DueSoonCandidateTask[]>;
  findProjectsByIds(
    projectIds: readonly string[],
  ): Promise<ReadonlyMap<string, DueSoonProjectInfo>>;
  lockTaskForReminder(
    task: DueSoonCandidateTask,
    remindedAt: string,
  ): Promise<boolean>;
  lockProjectForReminder(project: DueSoonProjectInfo): Promise<boolean>;
}

export interface DueReminderRecord {
  readonly id: string;
  readonly taskId: string;
  readonly dueDate: string;
  readonly daysLeft: number;
  readonly runId: string;
  readonly remindedAt: string;
}

export interface TaskDueReminderStore {
  recordIfAbsent(record: DueReminderRecord): Promise<boolean>;
}

export interface TaskDueSoonPublisher {
  publish(data: TaskDueSoonPayload): void | Promise<void>;
}

export interface CommandInboxRecord {
  readonly consumer: string;
  readonly eventId: string;
  readonly routingKey: string;
  readonly version: number;
  readonly source: string;
  readonly processedAt: string;
}

export interface CommandInboxStore {
  has(consumer: string, eventId: string): Promise<boolean>;
  markProcessed(record: CommandInboxRecord): Promise<void>;
}
