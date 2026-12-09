import {
  previousUtcDate,
  scheduledActivityDate,
  utcDayRange,
} from './nightly-aggregation.js';

describe('previousUtcDate', () => {
  it.each([
    ['2026-03-02T02:00:00Z', '2026-03-01'],
    ['2026-03-02T00:00:00Z', '2026-03-01'],
    ['2026-03-01T23:59:59.999Z', '2026-02-28'],
    // 01:00 on 2 March in Seoul is still 1 March in UTC.
    ['2026-03-02T01:00:00+09:00', '2026-02-28'],
    ['2027-01-01T02:00:00Z', '2026-12-31'],
    ['2028-03-01T02:00:00Z', '2028-02-29'],
  ])('gives the UTC day before %s as %s', (now, expected) => {
    expect(previousUtcDate(new Date(now))).toBe(expected);
  });
});

describe('utcDayRange', () => {
  it('starts at midnight UTC and ends at the next midnight', () => {
    expect(utcDayRange('2026-03-01')).toEqual({
      start: new Date('2026-03-01T00:00:00Z'),
      end: new Date('2026-03-02T00:00:00Z'),
    });
  });

  it('ends a leap day on 1 March', () => {
    expect(utcDayRange('2028-02-29').end).toEqual(
      new Date('2028-03-01T00:00:00Z'),
    );
  });

  it.each(['2026-02-30', '2026-13-01', '20260301', '2026-03-01T00:00:00Z', ''])(
    'rejects %j',
    (activityDate) => {
      expect(() => utcDayRange(activityDate)).toThrow(
        'The date must be a calendar day as YYYY-MM-DD.',
      );
    },
  );
});

describe('scheduledActivityDate', () => {
  const due = Date.parse('2026-03-02T02:00:00Z');
  // A scheduler job is created when the run before it starts, a day early.
  const created = Date.parse('2026-03-01T02:00:05Z');

  it('counts the day before the time the job was due', () => {
    expect(
      scheduledActivityDate({ timestamp: created, opts: { prevMillis: due } }),
    ).toBe('2026-03-01');
  });

  it('uses the creation time of a job that has no due time', () => {
    expect(scheduledActivityDate({ timestamp: due, opts: {} })).toBe(
      '2026-03-01',
    );
  });
});
