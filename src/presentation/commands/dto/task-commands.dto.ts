import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsISO8601,
  IsInt,
  IsString,
  Matches,
  Max,
  Min,
  ValidateIf,
  registerDecorator,
} from 'class-validator';

export function IsIanaTimeZone(): PropertyDecorator {
  return (target, propertyKey) => {
    registerDecorator({
      name: 'isIanaTimeZone',
      target: target.constructor,
      propertyName: String(propertyKey),
      validator: {
        validate(value: unknown): boolean {
          if (
            typeof value !== 'string' ||
            value.length === 0 ||
            value !== value.trim() ||
            /^[+-]/.test(value)
          ) {
            return false;
          }
          try {
            new Intl.DateTimeFormat('en-US', { timeZone: value });
            return true;
          } catch {
            return false;
          }
        },
        defaultMessage(): string {
          return 'timezone must be a valid IANA time zone';
        },
      },
    });
  };
}

export class ScanDueSoonTasksData {
  @IsString()
  @Matches(/\S/)
  runId!: string;

  @IsISO8601({ strict: true })
  scheduledAt!: string;

  @IsIanaTimeZone()
  timezone!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(31)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(365, { each: true })
  daysBefore?: number[];
}
