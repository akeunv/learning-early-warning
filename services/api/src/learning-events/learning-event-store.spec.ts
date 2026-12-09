import { toDate } from './learning-event-store.js';

describe('toDate', () => {
  it.each([
    ['2026-03-01T09:30:00Z', '2026-03-01T09:30:00.000Z'],
    ['2026-03-01T18:30:00.250+09:00', '2026-03-01T09:30:00.250Z'],
    // A leap second is kept in its minute and its UTC day.
    ['2026-03-01T23:59:60Z', '2026-03-01T23:59:59.999Z'],
    ['2026-03-01T23:59:60.5Z', '2026-03-01T23:59:59.999Z'],
    ['2026-03-02T08:59:60+09:00', '2026-03-01T23:59:59.999Z'],
  ])('reads %s as %s', (time, expected) => {
    expect(toDate(time).toISOString()).toBe(expected);
  });
});
