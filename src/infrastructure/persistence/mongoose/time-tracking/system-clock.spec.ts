import { SystemClock } from './system-clock';

it('SystemClock uses configured timezone across UTC midnight', () => {
  const clock = new SystemClock();
  jest.spyOn(clock, 'now').mockReturnValue(new Date('2026-11-30T18:00:00Z'));
  expect(clock.today()).toBe('2026-12-01');
  const utc = new SystemClock('UTC');
  jest.spyOn(utc, 'now').mockReturnValue(new Date('2026-11-30T18:00:00Z'));
  expect(utc.today()).toBe('2026-11-30');
});
