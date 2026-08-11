import { bandForHour, buildDaySpine, effortBaseline } from './day-spine.js';
import type { SessionSummary, TrailPoint } from './ropeteam.types.js';

const session = (over: Partial<SessionSummary>): SessionSummary =>
  ({
    sessionId: 's1',
    title: 't',
    project: 'ropeteam-api',
    startedAt: '2026-07-27T09:00:00.000Z',
    endedAt: '2026-07-27T10:00:00.000Z',
    tokens: { total: 100 },
    costUsd: 1,
    ...over,
  }) as SessionSummary;

describe('day spine — bands', () => {
  it('never labels work outside working hours', () => {
    // A "late night" band is an after-hours presence signal, which is a hard
    // non-goal — so anything early or late clamps to the nearest real band.
    for (let h = 0; h < 24; h++) {
      expect(['morning', 'midday', 'afternoon']).toContain(bandForHour(h));
    }
    expect(bandForHour(2)).toBe('morning');
    expect(bandForHour(23)).toBe('afternoon');
  });

  it('splits the working day into three, not into hours', () => {
    expect(bandForHour(9)).toBe('morning');
    expect(bandForHour(13)).toBe('midday');
    expect(bandForHour(16)).toBe('afternoon');
  });
});

describe('day spine — blocks', () => {
  it('places a block on its LAST activity day, not its first', () => {
    // The history-floor invariant restated: sessions span weeks, so a session
    // opened three weeks ago whose work happened today belongs on today.
    const days = buildDaySpine(
      [session({ startedAt: '2026-07-06T09:00:00.000Z', endedAt: '2026-07-27T10:00:00.000Z' })],
      [],
      'UTC',
    );
    expect(days).toHaveLength(1);
    expect(days[0].date).toBe('2026-07-27');
    expect(days[0].blocks[0].spanning).toBe(true);
  });

  it('does not mark a same-day session as spanning', () => {
    const days = buildDaySpine([session({})], [], 'UTC');
    expect(days[0].blocks[0].spanning).toBe(false);
  });

  it('gives every block a server-issued id and the session project', () => {
    const days = buildDaySpine(
      [session({ sessionId: 'a' }), session({ sessionId: 'b', project: 'ropeteam-ui' })],
      [],
      'UTC',
    );
    const blocks = days.flatMap((d) => d.blocks);
    expect(blocks.map((b) => b.id)).toEqual(['b1', 'b2']);
    expect(blocks.map((b) => b.project)).toEqual(['ropeteam-api', 'ropeteam-ui']);
  });

  it('buckets days in the ORG timezone, not UTC', () => {
    // 21:30 UTC is already the next day in Kolkata. Getting this wrong splits
    // one working day in two — the same trap the digest window hit.
    const s = session({
      startedAt: '2026-07-27T21:30:00.000Z',
      endedAt: '2026-07-27T21:30:00.000Z',
    });
    expect(buildDaySpine([s], [], 'UTC')[0].date).toBe('2026-07-27');
    expect(buildDaySpine([s], [], 'Asia/Kolkata')[0].date).toBe('2026-07-28');
  });

  it('takes day effort from the trail, never from summing sessions', () => {
    // A session spanning three days carries one token total that cannot be
    // split across them; summing blocks would count it in full three times.
    const trail: TrailPoint[] = [{ t: '2026-07-27T00:00:00.000Z', tok: 500, words: 40 }];
    const days = buildDaySpine([session({ tokens: { total: 9999 } })], trail, 'UTC');
    expect(days[0].effort.tokens).toBe(500);
    expect(days[0].effort.words).toBe(40);
  });

  it('orders blocks through the day', () => {
    const days = buildDaySpine(
      [
        session({ sessionId: 'pm', endedAt: '2026-07-27T16:00:00.000Z' }),
        session({ sessionId: 'am', endedAt: '2026-07-27T09:00:00.000Z' }),
      ],
      [],
      'UTC',
    );
    expect(days[0].blocks.map((b) => b.band)).toEqual(['morning', 'afternoon']);
  });

  it('skips a session with no usable timestamp rather than inventing a day', () => {
    expect(
      buildDaySpine([session({ startedAt: undefined, endedAt: undefined })], [], 'UTC'),
    ).toEqual([]);
  });
});

describe('day spine — effort baseline', () => {
  it('is suppressed below five active days, where percentiles are noise', () => {
    expect(effortBaseline([100, 200, 300, 400])).toBeNull();
    expect(effortBaseline([100, 200, 300, 400, 500])).not.toBeNull();
  });

  it('excludes zero days so the median does not collapse', () => {
    // Nobody works seven days a week; counting rest days would drag every
    // reference line toward zero and make any real day look exceptional.
    const withZeros = effortBaseline([0, 0, 100, 200, 300, 400, 500]);
    const without = effortBaseline([100, 200, 300, 400, 500]);
    expect(withZeros?.p50).toBe(without?.p50);
    expect(withZeros?.activeDays).toBe(5);
  });

  it('reports the four lines a reader asked for', () => {
    const b = effortBaseline([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    expect(b).toMatchObject({ p10: 20, p50: 60, p90: 100, mean: 55, activeDays: 10 });
  });
});

describe('spanning sessions do not fabricate a day', () => {
  const S = (id: string, from: string, to: string, tok: number) => ({
    sessionId: id,
    startedAt: from,
    endedAt: to,
    project: 'p',
    tokens: { total: tok },
  });

  it('states no per-block figure for a session that began on an earlier day', () => {
    // Real shape from production: opened 7 Apr, still worked 28 Jul, 4.3B
    // lifetime tokens. Printed beside a morning it read as that morning's work.
    const [day] = buildDaySpine(
      [S('s1', '2026-04-07T09:00:00Z', '2026-07-28T09:00:00Z', 4_333_600_000) as never],
      [{ t: '2026-07-28T00:00:00Z', tok: 120_000 }] as never,
      'UTC',
    );
    expect(day.blocks[0].spanning).toBe(true);
    expect(day.blocks[0].since).toBe('2026-04-07');
    expect(day.blocks[0].effort.tokens).toBe(0);
  });

  it('keeps the real total for a session that began and ended the same day', () => {
    const [day] = buildDaySpine(
      [S('s2', '2026-07-28T09:00:00Z', '2026-07-28T11:00:00Z', 50_000) as never],
      [{ t: '2026-07-28T00:00:00Z', tok: 50_000 }] as never,
      'UTC',
    );
    expect(day.blocks[0].spanning).toBe(false);
    expect(day.blocks[0].effort.tokens).toBe(50_000);
  });

  it('never invents a day total by summing lifetime block totals', () => {
    // No trail for this date. Summing blocks would report 6B tokens for one day.
    const [day] = buildDaySpine(
      [
        S('a', '2026-04-07T09:00:00Z', '2026-07-28T09:00:00Z', 4_333_600_000) as never,
        S('b', '2026-07-24T09:00:00Z', '2026-07-28T10:00:00Z', 1_345_900_000) as never,
      ],
      [],
      'UTC',
    );
    expect(day.effort.tokens).toBe(0);
  });
});
