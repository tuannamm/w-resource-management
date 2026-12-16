import type { Project } from '../../domain/project/project';
import type { Task } from '../../domain/task/task';

export interface ManagedProject {
  projectId: string;
  key: string;
  name: string;
  members: { userId: string; name: string; active: boolean }[];
}

export abstract class ResourceCommandReader {
  abstract requireActiveUser(userId: string): Promise<void>;
  abstract lockManager(project: Project): Promise<void>;
  abstract openTasks(userId: string): Promise<Task[]>;
  abstract managedProjects(
    userId: string,
  ): Promise<{ items: ManagedProject[] }>;
}
