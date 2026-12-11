import { DomainError } from '../errors/domain-error';
import { copyState } from '../snapshot';
import {
  MAX_FIELDS_PER_TYPE,
  normalizeField,
  sameValue,
  withOrder,
  type FieldDefinition,
  type FieldInput,
  type FieldPatch,
  type SchemaSnapshot,
} from './custom-fields';

export const TYPE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,19}$/;
export const TYPE_COLORS = [
  'brand',
  'ok',
  'warn',
  'err',
  'neutral',
  'violet',
] as const;
export const TYPE_ICONS = [
  'folder',
  'check-square',
  'clock',
  'clipboard',
  'stamp',
  'activity',
  'users',
  'calendar',
  'send',
  'pencil',
  'info',
  'alert',
] as const;
export type TypeColor = (typeof TYPE_COLORS)[number];
export type TypeIcon = (typeof TYPE_ICONS)[number];
export type TypeKind = 'project' | 'task';

export interface TypeState {
  id: string;
  code: string;
  name: string;
  description: string | null;
  color: TypeColor;
  icon: TypeIcon;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
  /** Task types only: the current version of the field schema. */
  schemaVersion?: number;
  /** Task types only: the fields of the current schema version. */
  fields?: FieldDefinition[];
}
/** What a project or task shows about its type. */
export type TypeSummary = Pick<
  TypeState,
  'id' | 'code' | 'name' | 'color' | 'icon' | 'active'
>;
export type TypePatch = Partial<
  Pick<TypeState, 'name' | 'description' | 'color' | 'icon'>
>;

/** A blank description is no description. */
const normalizeDescription = (value: string | null) => (value?.trim() ? value : null);

/** A classification label. The code never changes and a type is never deleted. */
export abstract class CatalogType {
  declare readonly id: string;
  declare readonly code: string;
  declare readonly name: string;
  declare readonly description: string | null;
  declare readonly color: TypeColor;
  declare readonly icon: TypeIcon;
  declare readonly active: boolean;
  declare readonly createdAt: string;
  declare readonly updatedAt: string;
  declare readonly version: number;

  constructor(state: TypeState) {
    if (!TYPE_CODE_PATTERN.test(state.code))
      throw new DomainError('VALIDATION_ERROR', 'Invalid type code', {
        fields: ['code'],
      });
    Object.assign(this, copyState(state), {
      description: normalizeDescription(state.description),
    });
  }
  toSnapshot(): TypeState {
    return copyState({ ...this }) as unknown as TypeState;
  }
  summary(): TypeSummary {
    const { id, code, name, color, icon, active } = this;
    return { id, code, name, color, icon, active };
  }
  update({ name, description, color, icon }: TypePatch): void {
    Object.assign(this, {
      ...(name !== undefined ? { name } : {}),
      ...(description !== undefined
        ? { description: normalizeDescription(description) }
        : {}),
      ...(color !== undefined ? { color } : {}),
      ...(icon !== undefined ? { icon } : {}),
    });
  }
  /** False when the type is already in that state. */
  setActive(active: boolean): boolean {
    if (this.active === active) return false;
    Object.assign(this, { active });
    return true;
  }
  advanceVersion(now: string): void {
    Object.assign(this, { version: this.version + 1, updatedAt: now });
  }
  /** Only task types carry custom fields. */
  currentSchema(): SchemaSnapshot | null {
    return null;
  }
}
export class ProjectType extends CatalogType {}

const invalidField = (...fields: string[]): never => {
  throw new DomainError('VALIDATION_ERROR', 'Invalid custom field', { fields });
};

/**
 * A task type also owns the custom fields its tasks fill in. Every change to
 * the field set moves `schemaVersion`; tasks keep the version they were
 * created with, so the stored versions are never edited.
 */
export class TaskType extends CatalogType {
  declare readonly schemaVersion: number;
  declare readonly fields: readonly FieldDefinition[];

  constructor(state: TypeState) {
    super({
      ...state,
      schemaVersion: state.schemaVersion ?? 1,
      fields: state.fields ?? [],
    });
  }
  override currentSchema(): SchemaSnapshot {
    return {
      typeId: this.id,
      version: this.schemaVersion,
      fields: copyState([...this.fields]),
    };
  }
  /** False when nothing changed, so no new schema version is made. */
  private replaceFields(next: FieldDefinition[]): boolean {
    const fields = withOrder(next);
    if (sameValue(fields, this.fields)) return false;
    Object.assign(this, { fields, schemaVersion: this.schemaVersion + 1 });
    return true;
  }
  addField(input: FieldInput): boolean {
    if (this.fields.length >= MAX_FIELDS_PER_TYPE)
      return invalidField('fields');
    if (this.fields.some((field) => field.key === input?.key))
      throw new DomainError('FIELD_KEY_TAKEN', 'Field key already exists');
    return this.replaceFields([
      ...this.fields,
      normalizeField(input, this.fields.length),
    ]);
  }
  changeField(key: string, patch: FieldPatch): boolean {
    const index = this.fields.findIndex((field) => field.key === key);
    if (index < 0)
      throw new DomainError('FIELD_NOT_FOUND', 'Field not found');
    const current = this.fields[index];
    const { order, ...rest } = patch;
    const defined = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined),
    );
    const changed = normalizeField(
      { ...current, ...defined, key, type: current.type },
      index,
      current,
    );
    const next = [...this.fields];
    next.splice(index, 1);
    const position =
      order === undefined
        ? index
        : Math.max(0, Math.min(Math.trunc(order), next.length));
    next.splice(position, 0, changed);
    return this.replaceFields(next);
  }
  reorderFields(keys: readonly string[]): boolean {
    const byKey = new Map(this.fields.map((field) => [field.key, field]));
    if (
      keys.length !== byKey.size ||
      new Set(keys).size !== keys.length ||
      keys.some((key) => !byKey.has(key))
    )
      return invalidField('keys');
    return this.replaceFields(keys.map((key) => byKey.get(key)!));
  }
}
