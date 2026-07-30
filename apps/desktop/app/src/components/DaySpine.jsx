import React from 'react';

// The work report as a timeline — a rail down the left with a dot per stretch
// of work, read top to bottom in the order it happened. Twin of the web's
// DaySpine; the two must not drift.
//
// Money is deliberately absent. It lives in its own tab beside the work it
// bought, and the body speaks tokens because that is what measures effort.

const BAND_LABEL = { morning: 'Morning', midday: 'Midday', afternoon: 'Afternoon' };

const OUTCOME = {
  landed: { mark: '✓', cls: 'ds-landed', label: 'landed' },
  progressed: { mark: '◔', cls: 'ds-progressed', label: 'progressed' },
  stuck: { mark: '⏸', cls: 'ds-stuck', label: 'stuck' },
  switched: { mark: '⤳', cls: 'ds-switched', label: 'switched' },
};

const fmtTok = (n) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${n || 0}`;

const dayLabel = (iso) => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
};

export default function DaySpine({ days }) {
  if (!days || !days.length) return null;
  return (
    <div className="ds-wrap">
      {days.map((day) => (
        <section key={day.date} className="ds-day">
          <header className="ds-day-head">
            <h3 className="ds-day-title">{dayLabel(day.date)}</h3>
            <span className="ds-day-effort">
              {/* Omit rather than print "0 tok" — an uncovered day is
                  unmeasured, not idle. */}
              {day.effort?.tokens ? `${fmtTok(day.effort.tokens)} tok` : ''}
              {day.effort?.tokens && day.effort?.words
                ? ` · ${day.effort.words.toLocaleString()} words typed`
                : ''}
            </span>
          </header>
          {day.summary && <p className="ds-day-summary">{day.summary}</p>}

          <ol className="ds-rail">
            {(day.blocks || []).map((b) => {
              const o = OUTCOME[b.outcome] || OUTCOME.progressed;
              return (
                <li key={b.id} className="ds-block">
                  <span className="ds-dot" aria-hidden />
                  <div className="ds-meta">
                    <span className="ds-band">{BAND_LABEL[b.band] || b.band}</span>
                    <span className="ds-project">{b.project}</span>
                    {b.spanning && (
                      <span className="ds-spanning">
                        continued{b.since ? ` since ${dayLabel(b.since)}` : ''}
                      </span>
                    )}
                    <span className={`ds-outcome ${o.cls}`}>
                      {o.mark} {o.label}
                    </span>
                  </div>
                  {b.headline && <p className="ds-headline">{b.headline}</p>}
                  {b.detail && <p className="ds-detail">{b.detail}</p>}
                  {(b.bullets || []).length > 0 && (
                    <ul className="ds-bullets">
                      {b.bullets.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  )}
                  {b.outcomeReason && <p className="ds-reason">{b.outcomeReason}</p>}
                  {/* Gated on `spanning`, not on the value: reports stored
                      before the server stopped writing lifetime totals still
                      carry them, and this fixes those without regenerating. */}
                  {!b.spanning && b.effort?.tokens ? (
                    <p className="ds-tok">{fmtTok(b.effort.tokens)} tok</p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
