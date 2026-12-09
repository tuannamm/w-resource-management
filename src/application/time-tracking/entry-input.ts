export interface EntryInput {
  projectId: string;
  taskId: string;
  workDate: string;
  durationMinutes: number;
  note?: string;
  billable?: boolean;
}
/** The project of an entry never changes; a patch only edits the work itself. */
export type EntryPatch = Partial<Omit<EntryInput, 'projectId'>>;
