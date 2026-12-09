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

export interface TaskReviewRequestedPayload {
  taskId: string;
  projectId: string;
  taskTitle: string;
  projectName: string;
  managerId: string;
}

export interface TaskReviewRequestedPublisher {
  publish(
    data: TaskReviewRequestedPayload,
    scopeRevision: number,
  ): void | Promise<void>;
}

export interface ProjectManagerChangedPayload {
  projectId: string;
  projectName: string;
  previousManagerId: string;
  managerId: string;
}

export interface ProjectManagerChangedPublisher {
  publish(
    data: ProjectManagerChangedPayload,
    scopeRevision: number,
  ): void | Promise<void>;
}

export interface TimesheetSubmittedPayload {
  timesheetId: string;
  userId: string;
  weekStart: string;
  userLabel: string;
}

export interface TimesheetSubmittedPublisher {
  publish(data: TimesheetSubmittedPayload): void | Promise<void>;
}
