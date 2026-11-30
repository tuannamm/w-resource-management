import { IsUUID } from 'class-validator';
import { optional } from './validation';
export class UserDto {
  @IsUUID('4') userId: string;
}
export class RemoveMemberDto {
  @optional() @IsUUID('4') reassignTo?: string;
}
