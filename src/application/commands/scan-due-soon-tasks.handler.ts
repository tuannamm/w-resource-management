import {
  DEFAULT_DUE_SOON_DAYS_BEFORE,
  formatTaskKey,
  isEligibleDueSoonTask,
  resolveDueSoonTargets,
} from '../../domain/task/due-soon';
import type {
  DueSoonCandidateTask,
  DueSoonProjectInfo,
  DueSoonTaskReader,
  TaskDueReminderStore,
  TaskDueSoonPublisher,
} from '../ports/due-reminder.ports';
import type { Clock, IdGenerator } from '../ports/resource.ports';
import type { TransactionRunner } from '../ports/task-completion.ports';

export const DEFAULT_DUE_SOON_SCAN_BATCH_SIZE = 100;

function createDueReminderLockConflictError(message: string): Error {
  const error = new Error(message) as Error & { errorLabels: string[] };
  error.name = 'DueReminderLockConflictError';
  error.errorLabels = ['TransientTransactionError'];
  return error;
}

export interface ScanDueSoonTasksInput {
  readonly runId: string;
  readonly scheduledAt: string;
  readonly timezone: string;
  readonly daysBefore?: readonly number[];
}

export interface ScanDueSoonTasksResult {
  readonly scanned: number;
  readonly reminded: number;
  readonly skippedDuplicates: number;
  readonly batches: number;
}

export class ScanDueSoonTasksHandler {
  constructor(
    private readonly reader: DueSoonTaskReader,
    private readonly reminders: TaskDueReminderStore,
    private readonly publisher: TaskDueSoonPublisher,
    private readonly uow: TransactionRunner,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly batchSize: number = DEFAULT_DUE_SOON_SCAN_BATCH_SIZE,
  ) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
      throw new Error('batchSize must be a positive safe integer');
    }
  }

  async execute(input: ScanDueSoonTasksInput): Promise<ScanDueSoonTasksResult> {
    const targets = resolveDueSoonTargets(
      input.scheduledAt,
      input.timezone,
      input.daysBefore ?? DEFAULT_DUE_SOON_DAYS_BEFORE,
    );

    let scanned = 0;
    let reminded = 0;
    let skippedDuplicates = 0;
    let batches = 0;

    for (const { dueDate, daysLeft } of targets) {
      let afterTaskId: string | undefined;
      for (;;) {
        const batch = await this.reader.findDueBatch(
          dueDate,
          this.batchSize,
          afterTaskId,
        );
        if (batch.length === 0) break;

        batches += 1;
        scanned += batch.length;
        const lastId = batch[batch.length - 1].id;
        const candidateTaskIds = batch.map((task) => task.id);

        const { batchReminded, batchSkipped } = await this.uow.run(
          async () => {
            const freshTasks = await this.reader.findTasksByIds(candidateTaskIds);
            const candidateTasks = freshTasks.filter(
              (task) =>
                task.deletedAt === null &&
                task.status !== 'done' &&
                task.dueDate === dueDate,
            );
            if (candidateTasks.length === 0) {
              return { batchReminded: 0, batchSkipped: 0 };
            }

            const projectIds = [
              ...new Set(candidateTasks.map((task) => task.projectId)),
            ];
            const freshProjects = await this.reader.findProjectsByIds(projectIds);

            const eligible: Array<{
              readonly task: DueSoonCandidateTask;
              readonly project: DueSoonProjectInfo;
            }> = [];
            for (const task of candidateTasks) {
              const project = freshProjects.get(task.projectId);
              if (
                project &&
                task.dueDate === dueDate &&
                isEligibleDueSoonTask(task, project)
              ) {
                eligible.push({ task, project });
              }
            }

            if (eligible.length === 0) {
              return { batchReminded: 0, batchSkipped: 0 };
            }

            let batchReminded = 0;
            let batchSkipped = 0;
            const remindedAt = this.clock.now();
            const lockedProjectIds = new Set<string>();

            for (const { task, project } of eligible) {
              const created = await this.reminders.recordIfAbsent({
                id: this.ids.next(),
                taskId: task.id,
                dueDate: task.dueDate!,
                daysLeft,
                runId: input.runId,
                remindedAt,
              });
              if (!created) {
                batchSkipped += 1;
                continue;
              }

              const taskLocked = await this.reader.lockTaskForReminder(
                task,
                remindedAt,
              );
              if (!taskLocked) {
                throw createDueReminderLockConflictError(
                  'Task changed concurrently during due-soon reminder',
                );
              }

              if (!lockedProjectIds.has(project.id)) {
                const projectLocked =
                  await this.reader.lockProjectForReminder(project);
                if (!projectLocked) {
                  throw createDueReminderLockConflictError(
                    'Project changed concurrently during due-soon reminder',
                  );
                }
                lockedProjectIds.add(project.id);
              }

              await this.publisher.publish({
                taskId: task.id,
                taskKey: formatTaskKey(project.key, task.number),
                title: task.title,
                projectId: project.id,
                projectName: project.name,
                dueDate: task.dueDate!,
                daysLeft,
                assigneeId: task.assigneeId ?? null,
                managerId: project.managerId ?? null,
              });
              batchReminded += 1;
            }

            return { batchReminded, batchSkipped };
          },
        );

        reminded += batchReminded;
        skippedDuplicates += batchSkipped;

        if (batch.length < this.batchSize || lastId === afterTaskId) {
          break;
        }
        afterTaskId = lastId;
      }
    }

    return { scanned, reminded, skippedDuplicates, batches };
  }
}
