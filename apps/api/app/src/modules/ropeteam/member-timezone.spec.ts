import { nextTimezone, TZ_SWITCH_AFTER_MS } from './member-timezone.js';

const T0 = '2026-07-29T12:00:00.000Z';
const plus = (ms: number) => new Date(Date.parse(T0) + ms).toISOString();

describe('nextTimezone — sticky adoption of a device-reported zone', () => {
  it('adopts the first zone a device ever reports, immediately', () => {
    expect(nextTimezone({}, 'Asia/Kolkata', T0)).toEqual({ timezone: 'Asia/Kolkata' });
  });

  it('a matching report clears any pending candidate', () => {
    const state = {
      timezone: 'Asia/Kolkata',
      timezoneCandidate: { zone: 'Europe/London', since: T0 },
    };
    expect(nextTimezone(state, 'Asia/Kolkata', plus(1000))).toEqual({
      timezone: 'Asia/Kolkata',
    });
  });

  it('a new zone waits out the sticky window before it wins', () => {
    const first = nextTimezone({ timezone: 'Asia/Kolkata' }, 'America/New_York', T0);
    expect(first).toEqual({
      timezone: 'Asia/Kolkata',
      timezoneCandidate: { zone: 'America/New_York', since: T0 },
    });
    // Still inside the window: the old zone holds.
    const held = nextTimezone(first, 'America/New_York', plus(TZ_SWITCH_AFTER_MS - 1));
    expect(held.timezone).toBe('Asia/Kolkata');
    // Persisted a full day: the move is real.
    expect(nextTimezone(held, 'America/New_York', plus(TZ_SWITCH_AFTER_MS))).toEqual({
      timezone: 'America/New_York',
    });
  });

  it('a layover does not reshuffle anything — flapping resets the clock', () => {
    const enRoute = nextTimezone({ timezone: 'Asia/Kolkata' }, 'Europe/London', T0);
    // Home again before the window elapsed: candidate clears.
    const home = nextTimezone(enRoute, 'Asia/Kolkata', plus(3600_000));
    expect(home).toEqual({ timezone: 'Asia/Kolkata' });
    // A different zone later starts its own clock from scratch.
    const again = nextTimezone(home, 'America/New_York', plus(7200_000));
    expect(again.timezoneCandidate).toEqual({ zone: 'America/New_York', since: plus(7200_000) });
  });

  it('garbage never enters the state', () => {
    expect(nextTimezone({ timezone: 'Asia/Kolkata' }, 'Not/AZone', T0)).toEqual({
      timezone: 'Asia/Kolkata',
    });
    expect(nextTimezone({ timezone: 'Asia/Kolkata' }, 42, T0)).toEqual({
      timezone: 'Asia/Kolkata',
    });
    expect(nextTimezone({}, '', T0)).toEqual({});
  });
});
