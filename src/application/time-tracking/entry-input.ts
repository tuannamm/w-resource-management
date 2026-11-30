export interface EntryInput {
  projectId: string;
  taskId?: string;
  workDate: string;
  durationMinutes: number;
  note?: string;
  billable?: boolean;
}
export type EntryPatch = Partial<EntryInput>;
