import { IsUUID } from 'class-validator';
import { OptionalField as optional } from '@lib-infrastructure/gateway-rpc/worker';
export class UserDto {
  @IsUUID('4') userId: string;
}
export class RemoveMemberDto {
  @optional() @IsUUID('4') reassignTo?: string;
}
