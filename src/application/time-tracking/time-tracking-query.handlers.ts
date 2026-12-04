import {
  canReadProjectEntries,
  canSeeProject,
  fail,
  requireMonday,
  requireRange,
} from '../../domain/time-tracking/time-tracking';
import type { ProjectFactsPort, TimeTrackingRepository } from './ports';
import { requireTimesheet } from './require-records';
import { entryView, timesheetView } from './time-tracking.views';
import {
  ListMyTimeEntriesQuery,
  ListProjectTimeEntriesQuery,
  GetMyTimesheetQuery,
  GetTimesheetQuery,
  ListTimesheetsQuery,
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
export class GetMyTimesheetHandler {
  constructor(private readonly repository: TimeTrackingRepository) {}
  async execute({ actor, weekStart }: GetMyTimesheetQuery) {
    requireMonday(weekStart);
    return timesheetView(
      this.repository,
      await this.repository.sheetForWeek(actor.userId, weekStart),
      actor.userId,
      weekStart,
      true,
    );
  }
}
export class GetTimesheetHandler {
  constructor(private readonly repository: TimeTrackingRepository) {}
  async execute({ id }: GetTimesheetQuery) {
    const sheet = await requireTimesheet(this.repository, id);
    return timesheetView(
      this.repository,
      sheet,
      sheet.userId,
      sheet.weekStart,
      true,
    );
  }
}
export class ListTimesheetsHandler {
  constructor(private readonly repository: TimeTrackingRepository) {}
  async execute({ filter }: ListTimesheetsQuery) {
    if (filter.weekStart) requireMonday(filter.weekStart);
    const result = await this.repository.sheets(filter);
    return {
      items: await Promise.all(
        result.items.map((sheet) =>
          timesheetView(
            this.repository,
            sheet,
            sheet.userId,
            sheet.weekStart,
            false,
          ),
        ),
      ),
      pageInfo: result.pageInfo,
    };
  }
}
