export interface ResourceCommandReceipt {
  operationKey: string;
  command: string;
  resultPayload: Record<string, unknown>;
  createdAt: string;
}

export abstract class ResourceCommandReceipts {
  abstract find(operationKey: string): Promise<ResourceCommandReceipt | null>;
  abstract create(receipt: ResourceCommandReceipt): Promise<void>;
}

export interface TaskAssignment {
  taskId: string;
  previousAssigneeId: string;
  newAssigneeId: string;
}
