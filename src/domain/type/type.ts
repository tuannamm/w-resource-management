import { DomainError } from '../errors/domain-error';
import { copyState } from '../snapshot';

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
}
export class ProjectType extends CatalogType {}
export class TaskType extends CatalogType {}
