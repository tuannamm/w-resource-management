export interface TransactionRunner {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

export interface TaskCompletedData {
  taskTitle: string;
  projectName: string;
  taskId: string;
  projectId: string;
  completedBy: string;
  completedAt: string;
}

export interface TaskCompletionPublisher {
  publish(data: TaskCompletedData): void | Promise<void>;
}
