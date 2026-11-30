import { DatabaseError } from '@lib-infrastructure/database';
import {
  Catch,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { throwError } from 'rxjs';
import { ApplicationError } from '../../../application/errors/application-error';
import { DomainError } from '../../../domain/errors/domain-error';
import type { GatewayRpcError } from '../contracts/gateway.contracts';

import { TIME_TRACKING_DOMAIN_STATUS } from '../time-tracking/domain-status';

const DOMAIN_STATUS: Record<string, number> = {
  MEMBER_NOT_FOUND: 404,
  TASK_NOT_FOUND: 404,
  IDEMPOTENCY_KEY_USED: 409,
  PROJECT_KEY_CONFLICT: 409,
  PROJECT_NOT_ARCHIVED: 409,
  MEMBER_EXISTS: 409,
  MEMBER_HAS_TASKS: 409,
  MANAGER_NOT_REMOVABLE: 409,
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

export function rpcError(error: unknown): GatewayRpcError {
  if (error instanceof DomainError)
    return {
      statusCode: Object.hasOwn(DOMAIN_STATUS, error.code)
        ? DOMAIN_STATUS[error.code]
        : 400,
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  if (error instanceof DatabaseError)
    return { statusCode: 503, code: error.code, message: error.message };
  if (error instanceof ApplicationError)
    return {
      statusCode: APPLICATION_STATUS[error.code],
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    };
  return {
    statusCode: 500,
    code: 'INTERNAL_ERROR',
    message: 'Internal resource service error',
  };
}

@Catch()
export class ResourceErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Resource');
  catch(error: unknown, host: ArgumentsHost) {
    const request = host.switchToRpc().getData();
    const payload = rpcError(error);
    this.logger.warn(
      JSON.stringify({
        requestId: request?.meta?.requestId,
        actor: request?.user?.sub,
        operation: request?.meta?.operationId,
        result: payload.code,
      }),
    );
    return throwError(() => payload);
  }
}
