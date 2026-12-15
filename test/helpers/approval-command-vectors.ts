export interface ApprovalCommandVector {
  command: 'create' | 'reassign';
  name: string;
  data: Record<string, unknown>;
  valid: boolean;
}
const subject = { type: 'task', id: 'task-key', label: 'Task' };
const scope = { type: 'project', id: 'project-key', label: 'Project' };
const create = {
  subject,
  scope,
  participants: { projectManager: ['user-key'] },
};
const update = {
  scope,
  role: 'projectManager',
  userIds: ['user-key'],
  revision: 1,
};
export const approvalCommandVectors: ApprovalCommandVector[] = [
  ...[
    undefined,
    null,
    [],
    'project',
    { ...scope, id: '' },
    { ...scope, type: '' },
    { ...scope, label: ' ' },
  ].flatMap((value) => [
    {
      command: 'create' as const,
      name: `invalid scope ${JSON.stringify(value)}`,
      data: { ...create, scope: value },
      valid: false,
    },
    {
      command: 'reassign' as const,
      name: `invalid scope ${JSON.stringify(value)}`,
      data: { ...update, scope: value },
      valid: false,
    },
  ]),
  { command: 'create', name: 'valid participants', data: create, valid: true },
  {
    command: 'create',
    name: 'permission policy',
    data: { ...create, participants: {} },
    valid: true,
  },
  ...[
    undefined,
    null,
    [],
    { projectManager: ['u', 'u'] },
    { projectManager: [123] },
    { projectManager: [' '] },
  ].map((value) => ({
    command: 'create' as const,
    name: `invalid participants ${JSON.stringify(value)}`,
    data: { ...create, participants: value },
    valid: false,
  })),
  { command: 'reassign', name: 'valid update', data: update, valid: true },
  {
    command: 'reassign',
    name: 'empty users',
    data: { ...update, userIds: [] },
    valid: true,
  },
  ...[undefined, null, 0, -1, 1.5, '1'].map((revision) => ({
    command: 'reassign' as const,
    name: `invalid revision ${revision}`,
    data: { ...update, revision },
    valid: false,
  })),
  {
    command: 'reassign',
    name: 'missing role',
    data: { ...update, role: undefined },
    valid: false,
  },
  {
    command: 'reassign',
    name: 'duplicate users',
    data: { ...update, userIds: ['u', 'u'] },
    valid: false,
  },
  {
    command: 'create',
    name: 'old approvers rejected',
    data: { ...create, approvers: [] },
    valid: false,
  },
  {
    command: 'create',
    name: 'old revision rejected',
    data: { ...create, scopeRevision: 1 },
    valid: false,
  },
  ...[
    undefined,
    null,
    [],
    'task',
    { ...subject, type: ' ' },
    { ...subject, id: ' ' },
    { ...subject, id: 123 },
    { ...subject, label: '' },
    { ...subject, label: 'x'.repeat(201) },
  ].map((subject) => ({
    command: 'create' as const,
    name: `invalid subject ${JSON.stringify(subject)}`,
    data: { ...create, subject },
    valid: false,
  })),
  ...[200, 201].flatMap((length) => [
    {
      command: 'create' as const,
      name: `subject label length ${length}`,
      data: { ...create, subject: { ...subject, label: 'x'.repeat(length) } },
      valid: length === 200,
    },
    {
      command: 'create' as const,
      name: `scope label length ${length}`,
      data: { ...create, scope: { ...scope, label: 'x'.repeat(length) } },
      valid: length === 200,
    },
  ]),
  ...[
    undefined,
    null,
    'user',
    [123],
    [' '],
    [''],
    Array.from({ length: 51 }, (_, i) => `user-${i}`),
  ].map((userIds) => ({
    command: 'reassign' as const,
    name: `invalid users ${JSON.stringify(userIds)}`,
    data: { ...update, userIds },
    valid: false,
  })),
  ...[50, 51].flatMap((length) => {
    const ids = Array.from({ length }, (_, i) => `user-${i}`);
    return [
      {
        command: 'create' as const,
        name: `participant count ${length}`,
        data: { ...create, participants: { projectManager: ids } },
        valid: length === 50,
      },
      {
        command: 'reassign' as const,
        name: `user count ${length}`,
        data: { ...update, userIds: ids },
        valid: length === 50,
      },
    ];
  }),
];
