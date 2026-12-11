import {
  applyValuePatch,
  checkFieldValue,
  normalizeField,
  validateNewValues,
  type FieldDefinition,
  type FieldInput,
} from './custom-fields';
import { TaskType } from './type';

const member = 'user-1';
const context = { isParticipant: (id: string) => id === member };
const def = (input: FieldInput) => normalizeField(input, 0);
const ok = (field: FieldDefinition, value: unknown) =>
  checkFieldValue(field, value, context);
const rule = (field: FieldDefinition, value: unknown) => {
  const result = ok(field, value);
  return result.ok ? null : result.rule;
};

describe('field value validation per type', () => {
  it('text and textarea: string, not blank, within maxLength', () => {
    const text = def({ key: 'name', label: 'Name', type: 'text', config: { maxLength: 5 } });
    expect(ok(text, 'abc')).toEqual({ ok: true, value: 'abc' });
    expect(rule(text, 'abcdef')).toBe('max_length');
    expect(rule(text, '  ')).toBe('blank');
    expect(rule(text, 4)).toBe('type');
    const area = def({ key: 'notes', label: 'Notes', type: 'textarea' });
    expect(area.config.maxLength).toBe(2000);
    expect(rule(area, 'x'.repeat(2001))).toBe('max_length');
  });
  it('number: finite, min, max and decimals', () => {
    const n = def({ key: 'cost', label: 'Cost', type: 'number', config: { min: 0, max: 10, decimals: 2 } });
    expect(ok(n, 1.25)).toEqual({ ok: true, value: 1.25 });
    expect(rule(n, -1)).toBe('min');
    expect(rule(n, 11)).toBe('max');
    expect(rule(n, 1.234)).toBe('decimals');
    expect(rule(n, '1')).toBe('type');
    expect(rule(n, Number.NaN)).toBe('type');
    expect(rule(def({ key: 'qty', label: 'Qty', type: 'number' }), 1.5)).toBe('decimals');
  });
  it('date and datetime: real calendar dates and offsets only', () => {
    const date = def({ key: 'due', label: 'Due', type: 'date' });
    expect(ok(date, '2026-02-28').ok).toBe(true);
    expect(rule(date, '2026-02-30')).toBe('format');
    expect(rule(date, '2026-2-3')).toBe('format');
    const at = def({ key: 'seen', label: 'Seen', type: 'datetime' });
    expect(ok(at, '2026-12-11T10:00:00+07:00')).toEqual({ ok: true, value: '2026-12-11T03:00:00.000Z' });
    expect(rule(at, '2026-12-11T10:00:00')).toBe('format');
    expect(rule(at, '2026-13-11T10:00:00Z')).toBe('format');
    expect(rule(at, '2026-02-30T10:00:00Z')).toBe('format');
    expect(rule(at, '2026-12-11T24:00:00Z')).toBe('format');
    expect(ok(date, '0099-02-28').ok).toBe(true);
  });
  it('select and multiselect: only active options, counts honoured', () => {
    const options = [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B', active: false },
      { value: 'c', label: 'C' },
    ];
    const one = def({ key: 'pick', label: 'Pick', type: 'select', options });
    expect(ok(one, 'a').ok).toBe(true);
    expect(rule(one, 'b')).toBe('option');
    expect(rule(one, 'zz')).toBe('option');
    const many = def({ key: 'picks', label: 'Picks', type: 'multiselect', options, config: { minSelected: 1, maxSelected: 2 } });
    expect(ok(many, ['a', 'c']).ok).toBe(true);
    expect(rule(many, [])).toBe('min_selected');
    expect(rule(many, ['a', 'c', 'a'])).toBe('duplicate');
    expect(rule(many, ['a', 'b'])).toBe('option');
    expect(rule(many, 'a')).toBe('type');
    const three = def({ key: 'trio', label: 'Trio', type: 'multiselect', options: [{ value: 'a', label: 'A' }, { value: 'c', label: 'C' }, { value: 'd', label: 'D' }], config: { maxSelected: 2 } });
    expect(rule(three, ['a', 'c', 'd'])).toBe('max_selected');
  });
  it('checkbox, user, url and email', () => {
    expect(ok(def({ key: 'flag', label: 'Flag', type: 'checkbox' }), false)).toEqual({ ok: true, value: false });
    expect(rule(def({ key: 'flag', label: 'Flag', type: 'checkbox' }), 'yes')).toBe('type');
    const user = def({ key: 'owner', label: 'Owner', type: 'user' });
    expect(ok(user, member).ok).toBe(true);
    expect(rule(user, 'stranger')).toBe('not_member');
    const url = def({ key: 'link', label: 'Link', type: 'url' });
    expect(ok(url, 'https://example.com/a').ok).toBe(true);
    expect(rule(url, 'javascript:alert(1)')).toBe('format');
    expect(rule(url, 'not a url')).toBe('format');
    const mail = def({ key: 'mail', label: 'Mail', type: 'email' });
    expect(ok(mail, 'a@b.co').ok).toBe(true);
    expect(rule(mail, 'a@b')).toBe('format');
  });
});

describe('field definitions', () => {
  it('rejects bad keys, configs, options and defaults', () => {
    const bad = (input: FieldInput) => () => def(input);
    const invalid = expect.objectContaining({ code: 'VALIDATION_ERROR' });
    expect(bad({ key: 'A', label: 'x', type: 'text' })).toThrow(invalid);
    expect(bad({ key: 'constructor', label: 'x', type: 'text' })).toThrow(invalid);
    expect(bad({ key: 'okay', label: ' ', type: 'text' })).toThrow(invalid);
    expect(bad({ key: 'okay', label: 'x', type: 'text', config: { min: 1 } })).toThrow(invalid);
    expect(bad({ key: 'okay', label: 'x', type: 'number', config: { min: 5, max: 1 } })).toThrow(invalid);
    expect(bad({ key: 'okay', label: 'x', type: 'select' })).toThrow(invalid);
    expect(bad({ key: 'okay', label: 'x', type: 'text', options: [{ value: 'a', label: 'A' }] })).toThrow(invalid);
    expect(bad({ key: 'okay', label: 'x', type: 'select', options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }] })).toThrow(invalid);
    expect(bad({ key: 'okay', label: 'x', type: 'number', defaultValue: 'nope' as never })).toThrow(invalid);
    expect(bad({ key: 'okay', label: 'x', type: 'user', defaultValue: member })).toThrow(invalid);
  });
});

const make = () =>
  new TaskType({
    id: 't',
    code: 'BUG',
    name: 'Bug',
    description: null,
    color: 'err',
    icon: 'alert',
    active: true,
    createdAt: 'x',
    updatedAt: 'x',
    version: 1,
  });

describe('TaskType schema versions', () => {
  it('starts at version 1 and moves one version per effective change', () => {
    const type = make();
    expect(type.currentSchema()).toEqual({ typeId: 't', version: 1, fields: [] });
    const v1 = type.currentSchema();
    expect(type.addField({ key: 'sev', label: 'Severity', type: 'text' })).toBe(true);
    expect(type.schemaVersion).toBe(2);
    // The copy handed out earlier is detached from later edits.
    expect(v1.fields).toEqual([]);
    const v2 = type.currentSchema();
    type.changeField('sev', { label: 'Sev', required: true });
    expect(type.schemaVersion).toBe(3);
    expect(v2.fields[0].label).toBe('Severity');
    expect(type.changeField('sev', { label: 'Sev' })).toBe(false);
    expect(type.schemaVersion).toBe(3);
    type.addField({ key: 'env', label: 'Env', type: 'text' });
    expect(type.reorderFields(['env', 'sev'])).toBe(true);
    expect(type.fields.map((f) => [f.key, f.order])).toEqual([['env', 0], ['sev', 1]]);
    expect(type.reorderFields(['env', 'sev'])).toBe(false);
    expect(type.schemaVersion).toBe(5);
    type.changeField('sev', { order: 0 });
    expect(type.fields.map((f) => f.key)).toEqual(['sev', 'env']);
  });
  it('refuses duplicate keys, unknown fields, partial orders and removed options', () => {
    const type = make();
    type.addField({ key: 'pick', label: 'Pick', type: 'select', options: [{ value: 'a', label: 'A' }] });
    expect(() => type.addField({ key: 'pick', label: 'x', type: 'text' })).toThrow(expect.objectContaining({ code: 'FIELD_KEY_TAKEN' }));
    expect(() => type.changeField('nope', {})).toThrow(expect.objectContaining({ code: 'FIELD_NOT_FOUND' }));
    expect(() => type.reorderFields([])).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(() => type.changeField('pick', { options: [{ value: 'b', label: 'B' }] })).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    type.changeField('pick', { options: [{ value: 'a', label: 'A', active: false }, { value: 'b', label: 'B' }] });
    expect(type.fields[0].options.map((o) => o.active)).toEqual([false, true]);
  });
  it('caps a type at 50 fields', () => {
    const type = make();
    for (let i = 0; i < 50; i++) type.addField({ key: `field_${i}`, label: `F${i}`, type: 'checkbox' });
    expect(() => type.addField({ key: 'one_more', label: 'x', type: 'checkbox' })).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
  });
});

describe('values against a schema version', () => {
  const fields = [
    def({ key: 'sev', label: 'Severity', type: 'text', required: true }),
    def({ key: 'qty', label: 'Qty', type: 'number', defaultValue: 3 }),
    def({ key: 'old', label: 'Old', type: 'text', active: false }),
    def({ key: 'who', label: 'Who', type: 'user' }),
  ];
  it('create: defaults, required, unknown and inactive keys', () => {
    expect(validateNewValues(fields, { sev: 'high' }, context)).toEqual({ sev: 'high', qty: 3 });
    expect(() => validateNewValues(fields, {}, context)).toThrow(expect.objectContaining({ code: 'CUSTOM_FIELD_REQUIRED', details: { fields: [expect.objectContaining({ key: 'sev' })] } }));
    const rejected = (value: object) => {
      try {
        validateNewValues(fields, { sev: 'x', ...value }, context);
      } catch (error: any) {
        return [error.code, error.details.fields.map((f: any) => `${f.key}:${f.rule}`)];
      }
    };
    expect(rejected({ ghost: 1 })).toEqual(['CUSTOM_FIELD_INVALID', ['ghost:unknown_field']]);
    expect(rejected({ old: 'x' })).toEqual(['CUSTOM_FIELD_INVALID', ['old:inactive_field']]);
    expect(rejected({ who: 'stranger', qty: 'a' })).toEqual(['CUSTOM_FIELD_INVALID', ['who:not_member', 'qty:type']]);
    expect(validateNewValues(fields, { sev: 'x', who: member, qty: null }, context)).toEqual({ sev: 'x', who: member, qty: 3 });
  });
  it('create: rejects more than 16 KB in total', () => {
    const area = [def({ key: 'aa', label: 'A', type: 'textarea', config: { maxLength: 5000 } }), def({ key: 'bb', label: 'B', type: 'textarea', config: { maxLength: 5000 } }), def({ key: 'cc', label: 'C', type: 'textarea', config: { maxLength: 5000 } }), def({ key: 'dd', label: 'D', type: 'textarea', config: { maxLength: 5000 } })];
    const big = 'x'.repeat(4500);
    expect(() => validateNewValues(area, { aa: big, bb: big, cc: big, dd: big }, context)).toThrow(expect.objectContaining({ code: 'CUSTOM_FIELD_INVALID', details: { fields: [expect.objectContaining({ rule: 'total_size' })] } }));
  });
  it('patch: sets, clears and reports only real changes', () => {
    const current = { sev: 'high', qty: 3 };
    expect(applyValuePatch(fields, current, { qty: 4, who: member }, context)).toEqual({ values: { sev: 'high', qty: 4, who: member }, changedKeys: ['qty', 'who'] });
    expect(applyValuePatch(fields, current, { qty: 3, who: null }, context).changedKeys).toEqual([]);
    expect(applyValuePatch(fields, current, { qty: null }, context)).toEqual({ values: { sev: 'high' }, changedKeys: ['qty'] });
    expect(() => applyValuePatch(fields, current, { sev: null }, context)).toThrow(expect.objectContaining({ code: 'CUSTOM_FIELD_REQUIRED' }));
    expect(() => applyValuePatch(fields, current, { old: 'x' }, context)).toThrow(expect.objectContaining({ code: 'CUSTOM_FIELD_INVALID' }));
    expect(() => applyValuePatch(fields, current, { ghost: 'x' }, context)).toThrow(expect.objectContaining({ code: 'CUSTOM_FIELD_INVALID' }));
  });
});
