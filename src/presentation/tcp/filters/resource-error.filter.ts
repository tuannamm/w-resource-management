import { DatabaseError } from '@lib-infrastructure/database';
import {
  createGatewayErrorFilter,
  statusFromTable,
} from '@lib-infrastructure/gateway-rpc/worker';
import {
  ApplicationError,
  FileStorageError,
} from '../../../application/errors/application-error';
import { DomainError } from '../../../domain/errors/domain-error';
import type { GatewayRpcError } from '@lib-infrastructure/gateway-rpc';

import { TIME_TRACKING_DOMAIN_STATUS } from '../time-tracking/domain-status';

const DOMAIN_STATUS: Record<string, number> = {
  TYPE_CODE_TAKEN: 409,
  TYPE_NOT_FOUND: 404,
  TYPE_INACTIVE: 422,
  TYPE_IMMUTABLE: 422,
  CUSTOM_FIELD_INVALID: 422,
  CUSTOM_FIELD_REQUIRED: 422,
  SCHEMA_VERSION_CONFLICT: 409,
  SCHEMA_NOT_FOUND: 404,
  FIELD_KEY_TAKEN: 409,
  FIELD_NOT_FOUND: 404,
  PROJECT_LOCKED: 409,
  PROJECT_NOT_READY: 409,
  PROJECT_NOT_SUBMITTED: 409,
  PROJECT_COMPLETED: 409,
  BUDGET_EXCEEDED: 409,
  MEMBER_NOT_FOUND: 404,
  TASK_NOT_FOUND: 404,
  COMMENT_NOT_FOUND: 404,
  CONCURRENT_UPDATE: 409,
  FORBIDDEN: 403,
  APPROVAL_PENDING: 409,
  IDEMPOTENCY_KEY_USED: 409,
  PROJECT_KEY_CONFLICT: 409,
  PROJECT_NOT_ARCHIVED: 409,
  MEMBER_EXISTS: 409,
  MEMBER_HAS_TASKS: 409,
  MANAGER_NOT_REMOVABLE: 409,
  SENIOR_MANAGER_NOT_ALLOWED: 409,
  UNAUTHENTICATED: 401,
  ...TIME_TRACKING_DOMAIN_STATUS,
};

const APPLICATION_STATUS: Record<ApplicationError['code'], number> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_ERROR: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  IDEMPOTENCY_KEY_USED: 409,
  DEPENDENCY_UNAVAILABLE: 503,
};

export function rpcError(error: unknown): GatewayRpcError | undefined {
  if (error instanceof DomainError)
    return {
      statusCode: statusFromTable(DOMAIN_STATUS, 400)(error.code),
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  if (error instanceof DatabaseError)
    return { statusCode: 503, code: error.code, message: error.message };
  if (error instanceof FileStorageError)
    return {
      statusCode: error.statusCode,
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  if (error instanceof ApplicationError)
    return {
      statusCode: statusFromTable(APPLICATION_STATUS)(error.code),
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  return undefined;
}

export const ResourceErrorFilter = createGatewayErrorFilter({
  service: 'resource service',
  map: rpcError,
});
