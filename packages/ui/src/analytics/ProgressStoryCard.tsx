import React, { useEffect, useRef, useState } from 'react';
import type { DevStatus } from '@ropeteam/contracts';
import type { AnalyticsDataSource } from './data-source.js';
import { fmtWhen } from './format.js';
import { ShotStrip, type StripShot } from './ShotStrip.js';
import { IconRefresh, IconSpinner } from './icons.js';

/**
 * The "Individual Progress Story" — the headline narrative for one member over
 * one timeframe, which is why it sits ABOVE the numbers rather than under them.
 *
 * The narrative is generated on the MEMBER's own machine and pushed; a viewer
 * only ever reads the cached result. So "nothing here yet" is a normal state,
 * not a failure, and a story can legitimately lag newer work — both of which
 * this card says out loud instead of implying the text is live.
 */

/** One timeframe chip — shaped to take a host page's window tabs as-is. */
export interface StoryTimeframe<K extends string = string> {
  k: K;
  label: string;
}

export interface ProgressStoryCardProps<K extends string> {
  dataSource: AnalyticsDataSource;
  memberId: string;
  /** Display name, for the "they've been inactive since" line. */
  memberName?: string;
  /** Inclusive window start (ISO). Omitted = all time. */
  from?: string;
  /** Human label for the window ("This Week") — shown, and sent for the prompt. */
  windowLabel: string;
  /** A host page's window tabs, mirrored as this card's chips. */
  timeframes?: readonly StoryTimeframe<K>[];
  selected?: K;
  onSelect?: (k: K) => void;
  /** Snapshot fields that make the staleness lines honest. */
  lastActivity?: string | null;
  status?: DevStatus;
  /** Build screenshots inside this window, newest first — shown under the narrative. */
  shots?: StripShot[];
}

type StoryState = 'loading' | 'done' | 'empty' | 'insufficient' | 'error';

/** Two hours without activity is the server's own "away" threshold. */
const AWAY_MS = 2 * 60 * 60 * 1000;

/** True when the member worked after the story was written — so it lags. */
const isStale = (lastActivity: string | null | undefined, createdAt: string): boolean => {
  const last = Date.parse(lastActivity ?? '');
  const made = Date.parse(createdAt);
  return !Number.isNaN(last) && !Number.isNaN(made) && last > made;
};

/**
 * Whether the member is away. Their machine is what generates stories, so an
 * away member's story is "as of when they were last working" — say that rather
 * than also nagging about unreflected activity.
 */
const isInactive = (status: DevStatus | undefined, lastActivity?: string | null): boolean => {
  if (status === 'away') return true;
  const last = Date.parse(lastActivity ?? '');
  return !Number.isNaN(last) && Date.now() - last > AWAY_MS;
};

export function ProgressStoryCard<K extends string>({
  dataSource,
  memberId,
  memberName,
  from,
  windowLabel,
  timeframes,
  selected,
  onSelect,
  lastActivity,
  status,
  shots,
}: ProgressStoryCardProps<K>): React.ReactElement {
  const [state, setState] = useState<StoryState>('loading');
  const [story, setStory] = useState<{ narrative: string; createdAt?: string } | null>(null);
  const [errorText, setErrorText] = useState('');
  const [attempt, setAttempt] = useState(0);
  // A late response from a superseded run (timeframe switched mid-flight) is
  // dropped rather than allowed to overwrite the current one.
  const runRef = useRef(0);
  // Set only by the Regenerate button, and consumed by the next request — so a
  // later timeframe switch doesn't keep forcing (and re-billing) generation.
  const forceRef = useRef(false);

  useEffect(() => {
    if (!memberId) return;
    const run = ++runRef.current;
    const refresh = forceRef.current;
    forceRef.current = false;
    setState('loading');
    setStory(null);
    setErrorText('');

    dataSource
      .getStory({ memberId, ...(from ? { from } : {}), window: windowLabel, refresh })
      .then((res) => {
        if (runRef.current !== run) return;
        if (res.kind === 'done') {
          const narrative = res.narrative.trim();
          if (!narrative) {
            setState('empty');
            return;
          }
          setStory({ narrative, createdAt: res.createdAt });
          setState('done');
          return;
        }
        if (res.kind === 'error') setErrorText(res.message);
        setState(res.kind);
      })
      .catch(() => {
        if (runRef.current !== run) return;
        setErrorText('Couldn’t load the progress story.');
        setState('error');
      });
  }, [dataSource, memberId, from, windowLabel, attempt]);

  const regenerate = (): void => {
    forceRef.current = true;
    setAttempt((n) => n + 1);
  };

  // The model writes a headline, then a blank line, then several paragraphs.
  // Keep them separate — one pre-line block of ~400 words reads as a wall.
  const [headline, ...rest] = (story?.narrative ?? '').split(/\n\s*\n/);
  const paragraphs = rest.map((t) => t.trim()).filter(Boolean);

  const stale = story?.createdAt ? isStale(lastActivity, story.createdAt) : false;
  const inactive = isInactive(status, lastActivity);
  const firstName = (memberName ?? '').trim().split(/\s+/)[0] || 'They';
  const when = story?.createdAt ? fmtWhen(story.createdAt) : '';

  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/[0.04] p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="eyebrow">Progress story</p>
        {timeframes && timeframes.length > 0 ? (
          <div
            role="tablist"
            aria-label="Story timeframe"
            className="inline-flex w-fit rounded-full border border-white/10 bg-white/5 p-0.5"
          >
            {timeframes.map((t) => (
              <button
                key={t.k}
                type="button"
                role="tab"
                aria-selected={t.k === selected}
                onClick={() => onSelect?.(t.k)}
                className={
                  'rounded-full px-3 py-1 n-label-medium transition-colors ' +
                  (t.k === selected
                    ? 'bg-white/10 text-text-primary'
                    : 'text-text-secondary hover:text-text-primary')
                }
              >
                {t.label}
              </button>
            ))}
          </div>
        ) : (
          <span className="n-label-medium text-text-muted">{windowLabel}</span>
        )}
      </div>

      {state === 'loading' && (
        <p className="flex items-center gap-2 n-p3 text-text-secondary" role="status">
          <IconSpinner size={14} className="text-primary-light" />
          Loading their progress story…
        </p>
      )}

      {state === 'done' && (
        <div className="flex flex-col gap-2">
          <p className="n-p2 text-text-primary">{headline}</p>
          {paragraphs.map((t, i) => (
            <p key={i} className="whitespace-pre-line n-p3 text-text-secondary">
              {t}
            </p>
          ))}
          {/* The story says what happened; the shots show what it looked like. */}
          {shots && shots.length > 0 && <ShotStrip shots={shots.slice(0, 4)} />}
        </div>
      )}

      {state === 'empty' && (
        <p className="n-p3 text-text-muted">
          No story for this timeframe yet — one appears once there’s work to summarise.
        </p>
      )}

      {state === 'insufficient' && (
        <p className="n-p3 text-text-muted">
          Not enough activity in {windowLabel.toLowerCase()} to write a summary.
        </p>
      )}

      {/* Quiet and non-blocking: the rest of the page stands on its own. */}
      {state === 'error' && <p className="n-p3 text-text-muted">{errorText}</p>}

      {state !== 'loading' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <button
            type="button"
            onClick={regenerate}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1 n-label-medium text-text-secondary transition-colors hover:text-text-primary"
          >
            <IconRefresh size={12} /> Regenerate
          </button>
          <span className="n-label-regular text-text-muted">
            {state === 'done' && when ? (
              inactive ? (
                <>
                  As of {when} · {firstName} inactive since — last story while working
                </>
              ) : stale ? (
                <>As of {when} · newer activity not yet reflected</>
              ) : (
                <>Generated {when} · for manager review</>
              )
            ) : (
              'AI-generated from check-ins & session summaries · for manager review'
            )}
          </span>
        </div>
      )}
    </section>
  );
}

export default ProgressStoryCard;
