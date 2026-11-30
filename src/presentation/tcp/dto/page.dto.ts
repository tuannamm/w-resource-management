import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';
import { optional } from './validation';
export class PageDto {
  @optional() @Type(() => Number) @IsInt() @Min(1) page = 1;
  @optional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 10;
}
