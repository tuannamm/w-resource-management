import {
  Inject,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { mergeMap, type Observable } from 'rxjs';
import type { TypeRepository } from '../../application/ports/type.ports';
import {
  PROJECT_TYPE_REPOSITORY,
  TASK_TYPE_REPOSITORY,
} from '../../bootstrap/tokens';

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null;

/**
 * Detail views carry `typeId`; clients get `type` instead. A task has a
 * `projectId`, a project does not, and a task also gets the custom field
 * definitions of its own schema version. List rows already come with `type`.
 */
@Injectable()
export class TypeEmbedInterceptor implements NestInterceptor {
  constructor(
    @Inject(PROJECT_TYPE_REPOSITORY)
    private readonly projectTypes: TypeRepository,
    @Inject(TASK_TYPE_REPOSITORY)
    private readonly taskTypes: TypeRepository,
  ) {}

  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next.handle().pipe(mergeMap((result) => this.embed(result)));
  }

  async embed(result: unknown): Promise<unknown> {
    if (!isRow(result)) return result;
    // The review detail nests its project.
    if (isRow(result.project))
      return { ...result, project: await this.embed(result.project) };
    if (!('typeId' in result)) return result;
    const { typeId, ...view } = result;
    const types = 'projectId' in view ? this.taskTypes : this.projectTypes;
    const type =
      typeof typeId === 'string' ? await types.find(typeId) : null;
    if (!('projectId' in view)) return { ...view, type: type?.summary() ?? null };
    // The definitions of the version the task was created with, never the latest.
    const { schemaVersion } = view;
    const schema =
      typeof typeId === 'string' && typeof schemaVersion === 'number'
        ? await types.findSchema(typeId, schemaVersion)
        : null;
    return { ...view, type: type?.summary() ?? null, fields: schema?.fields ?? [] };
  }
}
