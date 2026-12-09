import {
  canReadProjectTimesheet,
  type Actor,
  canReadProjectEntries,
  canSeeProject,
  fail,
  requireMonday,
  requireRange,
} from '../../domain/time-tracking/time-tracking';
import type {
  BudgetRepository,
  ProjectFactsPort,
  TimeTrackingRepository,
} from './ports';
import { computeBudgetImpact } from './review-command.handlers';
import { requireTimesheet } from './require-records';
import {
  budgetImpactView,
  entryView,
  timesheetView,
} from './time-tracking.views';
import {
  ListMyTimeEntriesQuery,
  ListProjectTimeEntriesQuery,
  GetProjectWeekQuery,
  GetTimesheetQuery,
  GetBudgetImpactQuery,
  ListProjectTimesheetsQuery,
} from './time-tracking.queries';
export class ListMyTimeEntriesHandler {
  constructor(private readonly repository: TimeTrackingRepository) {}
  async execute({ actor, from, to, page }: ListMyTimeEntriesQuery) {
    requireRange(from, to);
    const result = await this.repository.listMyEntries(actor.userId, {
      from,
      to,
      ...page,
    });
    return {
      items: result.items.map(entryView),
      pageInfo: result.pageInfo,
    };
  }
}
export class ListProjectTimeEntriesHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
  ) {}
  async execute({
    actor,
    projectId,
    from,
    to,
    userId,
    page,
  }: ListProjectTimeEntriesQuery) {
    requireRange(from, to);
    const project = await this.facts.project(projectId);
    if (!project) fail('PROJECT_NOT_FOUND');
    if (!canReadProjectEntries(project, actor)) {
      if (!canSeeProject(actor, project)) fail('PROJECT_NOT_FOUND');
      fail('FORBIDDEN');
    }
    const result = await this.repository.listProjectEntries(projectId, {
      from,
      to,
      ...(userId ? { userId } : {}),
      ...page,
    });
    return {
      items: result.items.map(entryView),
      pageInfo: result.pageInfo,
    };
  }
}
async function readableProject(
  facts: ProjectFactsPort,
  actor: Actor,
  projectId: string,
) {
  const project = await facts.project(projectId);
  if (!project) fail('PROJECT_NOT_FOUND');
  if (!canReadProjectTimesheet(project, actor)) {
    if (!canSeeProject(actor, project)) fail('PROJECT_NOT_FOUND');
    fail('FORBIDDEN');
  }
  return project;
}
export class GetProjectWeekHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
  ) {}
  async execute({ actor, projectId, weekStart }: GetProjectWeekQuery) {
    requireMonday(weekStart);
    await readableProject(this.facts, actor, projectId);
    return timesheetView(
      this.repository,
      await this.repository.sheetForWeek(projectId, weekStart),
      projectId,
      weekStart,
      true,
    );
  }
}
export class GetTimesheetHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
  ) {}
  async execute({ actor, id }: GetTimesheetQuery) {
    const sheet = await requireTimesheet(this.repository, id);
    await readableProject(this.facts, actor, sheet.projectId);
    return timesheetView(
      this.repository,
      sheet,
      sheet.projectId,
      sheet.weekStart,
      true,
    );
  }
}
export class GetBudgetImpactHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly budget: BudgetRepository,
    private readonly facts: ProjectFactsPort,
  ) {}
  async execute({ actor, id }: GetBudgetImpactQuery) {
    const sheet = await requireTimesheet(this.repository, id);
    await readableProject(this.facts, actor, sheet.projectId);
    return budgetImpactView(
      await computeBudgetImpact(this.repository, this.budget, sheet),
    );
  }
}
export class ListProjectTimesheetsHandler {
  constructor(
    private readonly repository: TimeTrackingRepository,
    private readonly facts: ProjectFactsPort,
  ) {}
  async execute({ actor, filter }: ListProjectTimesheetsQuery) {
    if (filter.weekStart) requireMonday(filter.weekStart);
    await readableProject(this.facts, actor, filter.projectId);
    const result = await this.repository.sheets(filter);
    return {
      items: await Promise.all(
        result.items.map((sheet) =>
          timesheetView(
            this.repository,
            sheet,
            sheet.projectId,
            sheet.weekStart,
            false,
          ),
        ),
      ),
      pageInfo: result.pageInfo,
    };
  }
}
