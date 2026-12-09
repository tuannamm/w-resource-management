export const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function fromDocument<T>(document: any): T {
  const {
    _id,
    managerLockSeq: _managerLockSeq,
    taskLockSeq: _taskLockSeq,
    ...rest
  } = document;
  const iso = (value: unknown) =>
    value instanceof Date ? value.toISOString() : value;
  for (const field of [
    'createdAt',
    'updatedAt',
    'deletedAt',
    'managerAssignedAt',
    'reviewedAt',
  ]) {
    if (field in rest) rest[field] = iso(rest[field]);
  }
  if (rest.members)
    rest.members = rest.members.map((member: any) => ({
      ...member,
      addedAt: iso(member.addedAt),
    }));
  return { id: _id, ...rest } as T;
}
export function toDocument<T extends { id: string }>(value: T) {
  const { id, ...rest } = value;
  return { _id: id, ...rest };
}
