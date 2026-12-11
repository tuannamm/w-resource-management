import { DomainError } from '../errors/domain-error';

/** Value kinds a task type can ask for (plan CF-D1). */
export const FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'date',
  'datetime',
  'select',
  'multiselect',
  'checkbox',
  'user',
  'url',
  'email',
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;
/** Words the gateway refuses as JSON keys (see UNSAFE_KEYS) cannot name a field. */
const RESERVED_FIELD_KEYS = ['constructor', 'prototype'];
export const OPTION_VALUE_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_FIELDS_PER_TYPE = 50;
export const MAX_OPTIONS_PER_FIELD = 50;
export const MAX_CUSTOM_FIELDS_BYTES = 16 * 1024;

export type FieldValue = string | number | boolean | string[];
export type CustomFieldValues = Record<string, FieldValue>;

export interface FieldOption {
  value: string;
  label: string;
  active: boolean;
}
export interface FieldConfig {
  maxLength?: number;
  min?: number;
  max?: number;
  decimals?: number;
  minSelected?: number;
  maxSelected?: number;
}
export interface FieldDefinition {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  defaultValue: FieldValue | null;
  helpText: string | null;
  order: number;
  active: boolean;
  config: FieldConfig;
  options: FieldOption[];
}
/** What an admin sends to add a field; the rest is defaulted. */
export interface FieldInput {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  defaultValue?: FieldValue | null;
  helpText?: string | null;
  active?: boolean;
  config?: FieldConfig;
  options?: Array<Pick<FieldOption, 'value' | 'label'> & { active?: boolean }>;
}
/** Key and type never change; everything else may. */
export type FieldPatch = Partial<Omit<FieldInput, 'key' | 'type'>> & {
  /** New 0-based position; the other fields shift. */
  order?: number;
};

/** One immutable version of a task type's fields. */
export interface SchemaSnapshot {
  typeId: string;
  version: number;
  fields: FieldDefinition[];
}

export interface ValueProblem {
  key: string | null;
  rule: string;
  message: string;
}

const invalidDefinition = (...fields: string[]): never => {
  throw new DomainError('VALIDATION_ERROR', 'Invalid custom field', { fields });
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max;
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const CONFIG_KEYS: Record<FieldType, readonly (keyof FieldConfig)[]> = {
  text: ['maxLength'],
  textarea: ['maxLength'],
  number: ['min', 'max', 'decimals'],
  date: [],
  datetime: [],
  select: [],
  multiselect: ['minSelected', 'maxSelected'],
  checkbox: [],
  user: [],
  url: [],
  email: [],
};

function normalizeConfig(type: FieldType, raw: unknown): FieldConfig {
  if (raw === undefined || raw === null) raw = {};
  if (!isRecord(raw)) return invalidDefinition('config');
  const allowed = CONFIG_KEYS[type];
  for (const key of Object.keys(raw))
    if (!allowed.includes(key as keyof FieldConfig))
      invalidDefinition(`config.${key}`);
  const config: FieldConfig = {};
  const pick = (key: keyof FieldConfig) =>
    raw[key] === null || raw[key] === undefined ? undefined : raw[key];
  if (type === 'text' || type === 'textarea') {
    const max = type === 'text' ? 1000 : 5000;
    const value = pick('maxLength') ?? (type === 'text' ? 255 : 2000);
    if (!isInt(value, 1, max)) invalidDefinition('config.maxLength');
    config.maxLength = value as number;
  }
  if (type === 'number') {
    for (const key of ['min', 'max'] as const) {
      const value = pick(key);
      if (value === undefined) continue;
      if (!isFiniteNumber(value)) invalidDefinition(`config.${key}`);
      config[key] = value as number;
    }
    if (
      config.min !== undefined &&
      config.max !== undefined &&
      config.min > config.max
    )
      invalidDefinition('config.min', 'config.max');
    const decimals = pick('decimals') ?? 0;
    if (!isInt(decimals, 0, 6)) invalidDefinition('config.decimals');
    config.decimals = decimals as number;
  }
  if (type === 'multiselect') {
    for (const key of ['minSelected', 'maxSelected'] as const) {
      const value = pick(key);
      if (value === undefined) continue;
      if (!isInt(value, 1, MAX_OPTIONS_PER_FIELD))
        invalidDefinition(`config.${key}`);
      config[key] = value as number;
    }
    if (
      config.minSelected !== undefined &&
      config.maxSelected !== undefined &&
      config.minSelected > config.maxSelected
    )
      invalidDefinition('config.minSelected', 'config.maxSelected');
  }
  return config;
}

function normalizeOptions(
  type: FieldType,
  raw: unknown,
  previous: readonly FieldOption[],
): FieldOption[] {
  const hasOptions = type === 'select' || type === 'multiselect';
  if (raw === undefined || raw === null) raw = hasOptions ? undefined : [];
  if (!hasOptions) {
    if (Array.isArray(raw) && raw.length === 0) return [];
    return invalidDefinition('options');
  }
  if (
    !Array.isArray(raw) ||
    raw.length < 1 ||
    raw.length > MAX_OPTIONS_PER_FIELD
  )
    return invalidDefinition('options');
  const seen = new Set<string>();
  const options = raw.map((item: unknown, index): FieldOption => {
    if (!isRecord(item)) return invalidDefinition(`options.${index}`);
    const { value, label, active } = item;
    if (typeof value !== 'string' || !OPTION_VALUE_PATTERN.test(value))
      invalidDefinition(`options.${index}.value`);
    const text = typeof label === 'string' ? label.trim() : '';
    if (text.length < 1 || text.length > 100)
      invalidDefinition(`options.${index}.label`);
    if (active !== undefined && typeof active !== 'boolean')
      invalidDefinition(`options.${index}.active`);
    if (seen.has(value as string)) invalidDefinition(`options.${index}.value`);
    seen.add(value as string);
    return {
      value: value as string,
      label: text,
      active: (active as boolean | undefined) ?? true,
    };
  });
  // A value that exists in the current version never disappears; it is switched off.
  for (const option of previous)
    if (!seen.has(option.value)) invalidDefinition('options');
  if (!options.some((option) => option.active)) invalidDefinition('options');
  return options;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME =
  /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isCalendarDate(text: string): boolean {
  const match = DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(`${text}T00:00:00.000Z`);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export interface ValueContext {
  /** True when the user is the project manager or a member. */
  isParticipant(userId: string): boolean;
}

type Checked =
  | { ok: true; value: FieldValue }
  | { ok: false; rule: string; message: string };
const bad = (rule: string, message: string): Checked => ({
  ok: false,
  rule,
  message,
});
const good = (value: FieldValue): Checked => ({ ok: true, value });

/** Validates one value against one field; returns the value as it is stored. */
export function checkFieldValue(
  field: FieldDefinition,
  value: unknown,
  context: ValueContext,
): Checked {
  const { config } = field;
  switch (field.type) {
    case 'text':
    case 'textarea': {
      if (typeof value !== 'string') return bad('type', 'Expected a string');
      if (!value.trim()) return bad('blank', 'Value is blank');
      const max = config.maxLength ?? (field.type === 'text' ? 255 : 2000);
      if (value.length > max) return bad('max_length', `At most ${max} characters`);
      return good(value);
    }
    case 'number': {
      if (!isFiniteNumber(value)) return bad('type', 'Expected a number');
      if (config.min !== undefined && value < config.min)
        return bad('min', `At least ${config.min}`);
      if (config.max !== undefined && value > config.max)
        return bad('max', `At most ${config.max}`);
      const scale = 10 ** (config.decimals ?? 0);
      if (Math.abs(value * scale - Math.round(value * scale)) > 1e-7)
        return bad('decimals', `At most ${config.decimals ?? 0} decimal places`);
      return good(value);
    }
    case 'date':
      if (typeof value !== 'string' || !isCalendarDate(value))
        return bad('format', 'Expected a date as YYYY-MM-DD');
      return good(value);
    case 'datetime': {
      if (
        typeof value !== 'string' ||
        !DATETIME.test(value) ||
        !isCalendarDate(value.slice(0, 10)) ||
        Number.isNaN(Date.parse(value))
      )
        return bad('format', 'Expected an ISO 8601 date-time with offset');
      return good(new Date(value).toISOString());
    }
    case 'select': {
      if (typeof value !== 'string') return bad('type', 'Expected a string');
      if (!field.options.some((o) => o.active && o.value === value))
        return bad('option', 'Not an available option');
      return good(value);
    }
    case 'multiselect': {
      if (
        !Array.isArray(value) ||
        value.some((item) => typeof item !== 'string')
      )
        return bad('type', 'Expected a list of strings');
      const items = value as string[];
      if (new Set(items).size !== items.length)
        return bad('duplicate', 'Duplicate choices');
      const available = new Set(
        field.options.filter((o) => o.active).map((o) => o.value),
      );
      if (items.some((item) => !available.has(item)))
        return bad('option', 'Not an available option');
      if (items.length < (config.minSelected ?? 1))
        return bad('min_selected', `At least ${config.minSelected ?? 1} choices`);
      if (config.maxSelected !== undefined && items.length > config.maxSelected)
        return bad('max_selected', `At most ${config.maxSelected} choices`);
      return good(items);
    }
    case 'checkbox':
      if (typeof value !== 'boolean') return bad('type', 'Expected true or false');
      return good(value);
    case 'user': {
      if (typeof value !== 'string' || !value || value.length > 128)
        return bad('type', 'Expected a user id');
      if (!context.isParticipant(value))
        return bad('not_member', 'User is not a member of the project');
      return good(value);
    }
    case 'url': {
      if (typeof value !== 'string' || value.length > 2000)
        return bad('format', 'Expected an http(s) URL');
      try {
        const { protocol } = new URL(value);
        if (protocol !== 'http:' && protocol !== 'https:') throw new Error();
      } catch {
        return bad('format', 'Expected an http(s) URL');
      }
      return good(value);
    }
    case 'email':
      if (typeof value !== 'string' || value.length > 254 || !EMAIL.test(value))
        return bad('format', 'Expected an email address');
      return good(value);
  }
}

/** Builds a complete definition; throws VALIDATION_ERROR naming the bad parts. */
export function normalizeField(
  input: FieldInput,
  order: number,
  previous?: FieldDefinition,
): FieldDefinition {
  if (!isRecord(input)) return invalidDefinition('field');
  const { key, type } = input;
  if (
    typeof key !== 'string' ||
    !FIELD_KEY_PATTERN.test(key) ||
    RESERVED_FIELD_KEYS.includes(key)
  )
    invalidDefinition('key');
  if (!FIELD_TYPES.includes(type as FieldType)) invalidDefinition('type');
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  if (label.length < 1 || label.length > 100) invalidDefinition('label');
  if (input.required !== undefined && typeof input.required !== 'boolean')
    invalidDefinition('required');
  if (input.active !== undefined && typeof input.active !== 'boolean')
    invalidDefinition('active');
  const rawHelp = input.helpText;
  if (rawHelp !== undefined && rawHelp !== null && typeof rawHelp !== 'string')
    invalidDefinition('helpText');
  const helpText = rawHelp?.trim() ? rawHelp.trim() : null;
  if (helpText && helpText.length > 300) invalidDefinition('helpText');
  const fieldType = type as FieldType;
  const definition: FieldDefinition = {
    key: key as string,
    label,
    type: fieldType,
    required: input.required ?? false,
    defaultValue: null,
    helpText,
    order,
    active: input.active ?? true,
    config: normalizeConfig(fieldType, input.config),
    options: normalizeOptions(fieldType, input.options, previous?.options ?? []),
  };
  const raw = input.defaultValue;
  if (raw !== undefined && raw !== null) {
    if (fieldType === 'user') invalidDefinition('defaultValue');
    const checked = checkFieldValue(definition, raw, {
      isParticipant: () => false,
    });
    if (!checked.ok) invalidDefinition('defaultValue');
    else definition.defaultValue = checked.value;
  }
  return definition;
}

export const withOrder = (fields: readonly FieldDefinition[]) =>
  fields.map((field, order) => ({ ...field, order }));

export const sameValue = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const invalid = (problems: ValueProblem[]): never => {
  throw new DomainError(
    'CUSTOM_FIELD_INVALID',
    'Custom field values are invalid',
    { fields: problems },
  );
};
const required = (keys: string[]): never => {
  throw new DomainError(
    'CUSTOM_FIELD_REQUIRED',
    'Required custom fields are missing',
    {
      fields: keys.map(
        (key): ValueProblem => ({ key, rule: 'required', message: 'Required' }),
      ),
    },
  );
};

function checkSize(values: CustomFieldValues): void {
  if (Buffer.byteLength(JSON.stringify(values)) > MAX_CUSTOM_FIELDS_BYTES)
    invalid([
      {
        key: null,
        rule: 'total_size',
        message: `Custom fields exceed ${MAX_CUSTOM_FIELDS_BYTES} bytes`,
      },
    ]);
}

/**
 * Validates the values of a new task against its schema: unknown or inactive
 * keys are rejected, defaults fill absent keys, required keys must end up set.
 */
export function validateNewValues(
  fields: readonly FieldDefinition[],
  input: unknown,
  context: ValueContext,
): CustomFieldValues {
  if (input !== undefined && !isRecord(input))
    return invalid([{ key: null, rule: 'type', message: 'Expected an object' }]);
  const given = (input ?? {}) as Record<string, unknown>;
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const problems: ValueProblem[] = [];
  const values: CustomFieldValues = {};
  for (const [key, raw] of Object.entries(given)) {
    const field = byKey.get(key);
    if (!field) {
      problems.push({ key, rule: 'unknown_field', message: 'Unknown field' });
    } else if (!field.active) {
      problems.push({ key, rule: 'inactive_field', message: 'Field is inactive' });
    } else if (raw !== null) {
      const checked = checkFieldValue(field, raw, context);
      if (checked.ok) values[key] = checked.value;
      else problems.push({ key, rule: checked.rule, message: checked.message });
    }
  }
  if (problems.length) invalid(problems);
  const missing: string[] = [];
  for (const field of fields) {
    if (!field.active || field.key in values) continue;
    if (field.defaultValue !== null) values[field.key] = field.defaultValue;
    else if (field.required) missing.push(field.key);
  }
  if (missing.length) required(missing);
  checkSize(values);
  return values;
}

/**
 * Applies a partial edit (a value sets a key, null clears it) to a task's
 * stored values, checked against the schema version the task was created with.
 */
export function applyValuePatch(
  fields: readonly FieldDefinition[],
  current: CustomFieldValues,
  patch: unknown,
  context: ValueContext,
): { values: CustomFieldValues; changedKeys: string[] } {
  if (!isRecord(patch))
    return invalid([{ key: null, rule: 'type', message: 'Expected an object' }]);
  const byKey = new Map(fields.map((field) => [field.key, field]));
  const problems: ValueProblem[] = [];
  const missing: string[] = [];
  const values: CustomFieldValues = { ...current };
  const changedKeys: string[] = [];
  for (const [key, raw] of Object.entries(patch)) {
    const field = byKey.get(key);
    if (!field) {
      problems.push({ key, rule: 'unknown_field', message: 'Unknown field' });
      continue;
    }
    if (!field.active) {
      problems.push({ key, rule: 'inactive_field', message: 'Field is inactive' });
      continue;
    }
    if (raw === null) {
      if (field.required) missing.push(key);
      else if (key in values) {
        delete values[key];
        changedKeys.push(key);
      }
      continue;
    }
    const checked = checkFieldValue(field, raw, context);
    if (!checked.ok) {
      problems.push({ key, rule: checked.rule, message: checked.message });
    } else if (!sameValue(values[key], checked.value)) {
      values[key] = checked.value;
      changedKeys.push(key);
    }
  }
  if (problems.length) invalid(problems);
  if (missing.length) required(missing);
  checkSize(values);
  return { values, changedKeys };
}
