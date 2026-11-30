import { PageQuery } from '@lib-infrastructure/gateway-rpc/worker';
export class PageDto extends PageQuery({ defaultLimit: 10, maxLimit: 100 }) {}
