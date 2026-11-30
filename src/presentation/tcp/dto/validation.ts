import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { Matches, ValidateIf, isUUID, validateSync } from 'class-validator';
import { DomainError } from '../../../domain/errors/domain-error';
import type { GatewayRequest } from '../contracts/gateway.contracts';
export const optional = () =>
  ValidateIf((_object, value) => value !== undefined);
export const date = () => Matches(/^\d{4}-\d{2}-\d{2}$/);
export const statuses = ['todo', 'in_progress', 'in_review', 'done'] as const;
export const priorities = ['low', 'medium', 'high', 'urgent'] as const;
export function parse<T extends object>(
  dto: ClassConstructor<T>,
  value: unknown,
  options: {
    error?: (message: string, fields: string[]) => Error;
    objectField?: string;
  } = {},
): T {
  const invalid = (message: string, fields: string[]): never => {
    throw (
      options.error?.(message, fields) ??
      new DomainError('VALIDATION_ERROR', message, { fields })
    );
  };
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return invalid('JSON object is required', [options.objectField ?? 'body']);
  const keys = Object.keys(value);
  if (
    keys.some((key) => ['__proto__', 'prototype', 'constructor'].includes(key))
  )
    invalid('Invalid input fields', keys);
  const instance = plainToInstance(dto, value);
  const errors = validateSync(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
  });
  if (errors.length)
    invalid(
      'Invalid input fields',
      errors.map((error) => error.property),
    );
  // ES2023 class fields create undefined own keys even when omitted by the caller.
  // Remove them so PATCH merging preserves stored values; keep defined defaults.
  for (const key of Object.keys(instance) as (keyof T)[]) {
    if (instance[key] === undefined) delete instance[key];
  }
  return instance;
}
export function param(req: GatewayRequest, key: string): string {
  const value = req.params?.[key];
  if (!isUUID(value, '4'))
    throw new DomainError('VALIDATION_ERROR', 'Invalid ' + key, {
      fields: [key],
    });
  return value;
}
