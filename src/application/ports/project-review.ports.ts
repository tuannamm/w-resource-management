import type {
  Project,
  ProjectDecisionReasonCode,
  ProjectReadinessFacts,
} from '../../domain/project/project';
import type { TimeEntry } from '../../domain/time-tracking/time-tracking';
import type { Page, PageRequest } from './resource.ports';
import type { ProjectRow } from '../facts/resource-facts';

export interface ProjectReviewFilter {
  userId?: string;
  taskId?: string;
  weekStart?: string;
  /** Defaults to true: soft-deleted rows stay visible for audit. */
  includeDeleted?: boolean;
}

export abstract class ProjectReviewRepository {
  abstract readiness(project: Project): Promise<ProjectReadinessFacts>;
  abstract entries(projectId: string): Promise<TimeEntry[]>;
  abstract pageEntries(
    projectId: string,
    page: PageRequest,
    filter?: ProjectReviewFilter,
  ): Promise<Page<TimeEntry>>;
  /** Every guard writes the project document in the entry/settlement transaction. */
  abstract lockReview(projectId: string, round: number): Promise<boolean>;
  abstract bindRequest(
    projectId: string,
    round: number,
    requestId: string,
  ): Promise<boolean>;
  abstract attachReservation(
    projectId: string,
    round: number,
    requestId: string,
  ): Promise<boolean>;
}

export interface ProjectReviewFact {
  projectId: string;
  projectName: string;
  managerId: string;
  submittedBy: string;
  reviewRound: number;
  actor: string;
}
export interface ProjectReviewDecisionFact extends ProjectReviewFact {
  requestId: string;
  decidedBy: string;
  reason?: string;
  settledMinutes?: number;
}
export type ProjectReviewRowFact = ProjectReviewFact & ProjectRow;
export abstract class ProjectReviewPublisher {
  abstract submitted(
    data: ProjectReviewRowFact,
    scopeRevision: number,
  ): Promise<void>;
  abstract approved(
    data: ProjectReviewDecisionFact & ProjectRow & { settledMinutes: number },
  ): Promise<void>;
  abstract rejected(
    data: ProjectReviewDecisionFact &
      ProjectRow & {
        reason: string;
        reasonCode: ProjectDecisionReasonCode | null;
      },
  ): Promise<void>;
  abstract entryChanged(
    data: ProjectReviewFact & {
      entryId: string;
      operation: 'added' | 'updated' | 'deleted';
      before: Record<string, unknown> | null;
      after: Record<string, unknown>;
    },
  ): Promise<void>;
}
