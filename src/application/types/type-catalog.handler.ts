import type { Actor } from '../../domain/project/project-access';
import type { FieldInput, FieldPatch } from '../../domain/type/custom-fields';
import {
  TaskType,
  type CatalogType,
  type TypePatch,
  type TypeState,
} from '../../domain/type/type';
import type { Clock, IdGenerator } from '../ports/resource.ports';
import type { TransactionRunner } from '../ports/task-completion.ports';
import type { TypeRepository } from '../ports/type.ports';
import { checkVersion, fail, isDuplicate } from '../resource-support';

export const TYPES_MANAGE_PERMISSION = 'types:manage';

export type TypeCreate = Pick<TypeState, 'code' | 'name' | 'color' | 'icon'> & {
  description?: string | null;
};

function typeView(type: CatalogType) {
  const { createdAt: _created, updatedAt: _updated, ...view } = type.toSnapshot();
  return view;
}

function taskType(type: CatalogType): TaskType {
  if (!(type instanceof TaskType)) return fail('TYPE_NOT_FOUND', 'Type not found');
  return type;
}

function requireTypeManager(actor: Actor): void {
  if (!actor.permissions.has(TYPES_MANAGE_PERMISSION))
    fail('FORBIDDEN', 'Type management required');
}

/** One instance per catalog (project types, task types). */
export class TypeCatalogHandler {
  constructor(
    private readonly types: TypeRepository,
    private readonly make: (state: TypeState) => CatalogType,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly uow: TransactionRunner,
  ) {}

  /** Readable by every signed-in user; active types first, then by name. */
  async list() {
    const types = await this.types.list();
    types.sort(
      (a, b) =>
        Number(b.active) - Number(a.active) ||
        a.name.localeCompare(b.name, 'vi'),
    );
    return { items: types.map(typeView) };
  }

  async create(actor: Actor, input: TypeCreate) {
    requireTypeManager(actor);
    const now = this.clock.now();
    const type = this.make({
      id: this.ids.next(),
      code: input.code,
      name: input.name,
      description: input.description ?? null,
      color: input.color,
      icon: input.icon,
      active: true,
      createdAt: now,
      updatedAt: now,
      version: 1,
    });
    try {
      await this.uow.run(() => this.types.create(type));
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      return fail('TYPE_CODE_TAKEN', 'Type code already exists');
    }
    return typeView(type);
  }

  update(actor: Actor, id: string, patch: TypePatch & { version: number }) {
    return this.change(actor, id, patch.version, (type) => {
      type.update(patch);
      return true;
    });
  }

  setActive(actor: Actor, id: string, active: boolean, version: number) {
    return this.change(actor, id, version, (type) => type.setActive(active));
  }

  /** Task types only; every effective change makes a new schema version. */
  addField(actor: Actor, id: string, version: number, field: FieldInput) {
    return this.change(actor, id, version, (type) =>
      taskType(type).addField(field),
    );
  }

  updateField(
    actor: Actor,
    id: string,
    key: string,
    version: number,
    patch: FieldPatch,
  ) {
    return this.change(actor, id, version, (type) =>
      taskType(type).changeField(key, patch),
    );
  }

  reorderFields(actor: Actor, id: string, version: number, keys: string[]) {
    return this.change(actor, id, version, (type) =>
      taskType(type).reorderFields(keys),
    );
  }

  /** Readable by every signed-in user, like the catalog itself. */
  async getSchema(id: string, version: number) {
    const schema = await this.types.findSchema(id, version);
    if (!schema) return fail('SCHEMA_NOT_FOUND', 'Schema version not found');
    return { ...schema, typeId: id };
  }

  private async change(
    actor: Actor,
    id: string,
    version: number,
    apply: (type: CatalogType) => boolean,
  ) {
    requireTypeManager(actor);
    return this.uow.run(async () => {
      const type = await this.types.find(id);
      if (!type) return fail('TYPE_NOT_FOUND', 'Type not found');
      checkVersion(type.version, version);
      if (!apply(type)) return typeView(type);
      type.advanceVersion(this.clock.now());
      if (!(await this.types.save(type, version)))
        fail('CONCURRENT_UPDATE', 'Resource was modified');
      return typeView(type);
    });
  }
}
