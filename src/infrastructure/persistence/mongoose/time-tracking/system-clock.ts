import { Clock } from '../../../../application/time-tracking/ports';
export class SystemClock extends Clock {
  constructor(private readonly timezone = 'Asia/Ho_Chi_Minh') {
    super();
  }
  now(): Date {
    return new Date();
  }
  today(): string {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: this.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(this.now());
    const part = (type: string) =>
      parts.find((value) => value.type === type)!.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  }
}
