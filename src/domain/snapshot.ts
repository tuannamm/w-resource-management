/** Copy dates in the caller's realm and detach every nested aggregate value. */
export function copyState<T>(value: T): T {
  if (Object.prototype.toString.call(value) === '[object Date]')
    return new Date((value as Date).getTime()) as T;
  if (Array.isArray(value)) return value.map(copyState) as T;
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copyState(item)]),
    ) as T;
  return value;
}
