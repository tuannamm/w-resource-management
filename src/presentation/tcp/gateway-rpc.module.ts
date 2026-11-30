import { Module } from '@nestjs/common';
import { GatewayRpcModule } from '@lib-infrastructure/gateway-rpc/worker';
@Module({ imports: [GatewayRpcModule.forRoot()] })
export class ResourceGatewayRpcModule {}
