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
  projectId: string;
  projectName: string;
  weekStart: string;
  submittedBy: string;
}

export interface TimesheetSubmittedPublisher {
  publish(
    data: TimesheetSubmittedPayload,
    scopeRevision: number,
  ): void | Promise<void>;
}

export interface TaskAssignedPayload {
  taskId: string;
  projectId: string;
  taskTitle: string;
  projectName: string;
  assigneeId: string;
  previousAssigneeId?: string;
}

export interface TaskAssignedPublisher {
  publish(data: TaskAssignedPayload): void | Promise<void>;
}

export interface ProjectMemberAddedPayload {
  projectId: string;
  projectName: string;
  userId: string;
}

export interface ProjectMemberAddedPublisher {
  publish(data: ProjectMemberAddedPayload): void | Promise<void>;
}
