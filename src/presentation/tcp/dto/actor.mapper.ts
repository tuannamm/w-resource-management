import { ApplicationError } from '../../../application/errors/application-error';
import type { Actor } from '../../../domain/actor';
import type { GatewayRequest } from '../contracts/gateway.contracts';

export function actorOf(req: GatewayRequest): Actor {
  if (!req.user?.sub)
    throw new ApplicationError('UNAUTHENTICATED', 'Authentication required');
  return {
    userId: req.user.sub,
    permissions: new Set(req.user.permissions ?? []),
  };
}
