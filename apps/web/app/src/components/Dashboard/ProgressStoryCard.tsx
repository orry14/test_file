import React, { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { ShotStrip, type StripShot } from './ShotStrip';
import {
  ApiError,
  ropeteamApi,
  type ApiProgressStory,
  type ApiRopeStoryGen,
  type RopeDevStatus,
} from '@services/api';

/**
 * The web twin of the desktop app's "Individual Progress Story" (see
 * ProgressStory.jsx in the Ropeteam app) — the headline narrative for one member
 * over one timeframe, which is why it sits ABOVE the numbers rather than under
 * them.
 *
 * The narrative is generated on the MEMBER's own machine (their Claude) and
 * pushed to the API; a manager only ever reads the cached result via POST
 * /api/ropeteam/story. So "nothing here yet" is a normal state, not a failure,
 * and a story can legitimately lag newer work — both of which this card says out
 * loud instead of implying the text is live.
 */

/** One timeframe chip — shaped to take the host page's window tabs as-is. */
export interface StoryTimeframe<K extends string = string> {
  k: K;
  label: string;
}

interface ProgressStoryCardProps<K extends string> {
  /** Backend user id (= the ropeteam memberId). */
  memberId: string;
  /** Display name, for the "they've been inactive since" line. */
  memberName?: string;
  /** Inclusive window start (ISO). Omitted = all time, same as the API. */
  from?: string;
  /** Human label for the window ("This Week") — shown, and sent for the prompt. */
  windowLabel: string;
  /** The host page's window tabs, mirrored as this card's chips. */
  timeframes?: readonly StoryTimeframe<K>[];
  selected?: K;
  onSelect?: (k: K) => void;
  /** Snapshot fields that make the staleness lines honest. */
  lastActivity?: string | null;
  status?: RopeDevStatus;
  /** Generator health from the member's app — why their stories aren't landing. */
  storyGen?: ApiRopeStoryGen;
  /** Build screenshots inside this window, newest first — shown under the narrative. */
  shots?: StripShot[];
}

/**
 * `empty` = no story pushed for this window yet; `insufficient` = the window
 * holds too little work to summarise. Both are normal outcomes, not failures.
 */
type StoryState = 'loading' | 'done' | 'empty' | 'insufficient' | 'error';

/** Two hours without activity is the server's own "away" threshold. */
const AWAY_MS = 2 * 60 * 60 * 1000;

/** "Jul 27, 3:04 PM" — the same short stamp the desktop card uses. */
const fmtWhen = (iso: string): string => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t);
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString(
    [],
    { hour: 'numeric', minute: '2-digit' },
  )}`;
};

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
const isInactive = (status: RopeDevStatus | undefined, lastActivity?: string | null): boolean => {
  if (status === 'away') return true;
  const last = Date.parse(lastActivity ?? '');
  return !Number.isNaN(last) && Date.now() - last > AWAY_MS;
};

/**
 * The member's story-generator health, as reported on their heartbeat — lets a
 * manager see WHY stories aren't appearing without touching that machine.
 * Null on older desktop builds, which send nothing.
 */
const genStatus = (sg: ApiRopeStoryGen | undefined): { text: string; warn: boolean } | null => {
  if (!sg) return null;
  if (sg.binary === 'missing') {
    return { warn: true, text: 'their Claude CLI wasn’t found — stories can’t generate on their machine' };
  }
  if (sg.lastOutcome?.startsWith('err:')) {
    // The raw outcome is a CLI exit code / message from the member's machine —
    // useful in a log, meaningless to a manager reading a dashboard.
    return { warn: true, text: 'their machine couldn’t write one — it will try again' };
  }
  if (!sg.lastAt) return { warn: false, text: 'ready · hasn’t run yet' };
  const mins = Math.round((Date.now() - sg.lastAt) / 60000);
  return { warn: false, text: `last checked ${mins <= 0 ? 'just now' : `${mins}m ago`}` };
};

export function ProgressStoryCard<K extends string>({
  memberId,
  memberName,
  from,
  windowLabel,
  timeframes,
  selected,
  onSelect,
  lastActivity,
  status,
  storyGen,
  shots,
}: ProgressStoryCardProps<K>): React.ReactElement {
  const [state, setState] = useState<StoryState>('loading');
  const [story, setStory] = useState<ApiProgressStory | null>(null);
  // The quiet, already-phrased error line (only read in the `error` state).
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

    ropeteamApi
      .story({ memberId, ...(from ? { from } : {}), window: windowLabel, refresh })
      .then((res) => {
        if (runRef.current !== run) return;
        const narrative = res?.narrative?.trim();
        if (!narrative) {
          setState('empty');
          return;
        }
        setStory({ ...res, narrative });
        setState('done');
      })
      .catch((e: unknown) => {
        if (runRef.current !== run) return;
        const httpStatus = e instanceof ApiError ? e.status : 0;
        const message = e instanceof Error ? e.message : '';
        // 422 is the API's "nothing to show" — either no story has been pushed
        // for this window yet, or the window holds too little to summarise.
        if (httpStatus === 422) {
          setState(/not enough activity/i.test(message) ? 'insufficient' : 'empty');
          return;
        }
        setState('error');
        setErrorText(
          httpStatus === 403
            ? 'You don’t have access to this member’s progress story.'
            : httpStatus === 503
              ? 'Story generation is unavailable on the server right now.'
              : 'Couldn’t load the progress story.',
        );
      });
  }, [memberId, from, windowLabel, attempt]);

  const regenerate = (): void => {
    forceRef.current = true;
    setAttempt((n) => n + 1);
  };

  // The model writes a headline, a blank line, then the body — render the
  // headline distinctly, same as the desktop card.
  const [headline, ...rest] = (story?.narrative ?? '').split(/\n\s*\n/);
  const body = rest.join('\n\n');

  const gen = genStatus(storyGen);
  const stale = story ? isStale(lastActivity, story.createdAt) : false;
  const inactive = isInactive(status, lastActivity);
  const firstName = (memberName ?? '').trim().split(/\s+/)[0] || 'They';
  const when = story ? fmtWhen(story.createdAt) : '';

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
          <Loader2 size={14} className="animate-spin text-primary-light" />
          Loading their progress story…
        </p>
      )}

      {state === 'done' && (
        <div className="flex flex-col gap-2">
          <p className="n-p2 text-text-primary">{headline}</p>
          {body && <p className="whitespace-pre-line n-p3 text-text-secondary">{body}</p>}
          {/* The story says what happened; the shots show what it looked like. */}
          {shots && shots.length > 0 && <ShotStrip shots={shots.slice(0, 4)} />}
        </div>
      )}

      {state === 'empty' && (
        <p className="n-p3 text-text-muted">
          No story for this timeframe yet — one appears once they’ve synced some work.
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
            <RefreshCw size={12} /> Regenerate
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
          {gen && (
            <span className={`n-label-regular ${gen.warn ? 'text-error' : 'text-text-muted'}`}>
              · {gen.text}
            </span>
          )}
        </div>
      )}
    </section>
  );
}

export default ProgressStoryCard;
