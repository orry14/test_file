import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import { ChevronDown, Phone } from 'lucide-react';
import { ropeteamApi, ApiError, type ApiCheckinCall } from '@services/api';
import { timeAgo } from './statusMeta';

/**
 * A member's recorded daily check-in calls, synced from the Ropeteam desktop
 * app (see the backend `ropeteam` module). Each call has Edo's spoken recap as
 * a summary and the verbatim transcript, revealed on expand. Fetched live per
 * member — silent when the member has no synced calls (or isn't enrolled).
 */
interface CheckinCallsProps {
  /** Backend user id (= member.id) — the ropeteam memberId. */
  userId: string;
  /** The member's display name, for labeling their side of the transcript. */
  memberName: string;
}

/**
 * Calls recorded before the desktop filtered them can carry the model's
 * tool-call arguments as an "Edo" turn — raw JSON nobody spoke. Nothing a
 * person says parses as a JSON object, so that's the whole test.
 */
const isToolPayload = (text: string): boolean => {
  const t = (text || '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (!t.startsWith('{') || !t.endsWith('}')) return false;
  try {
    const v: unknown = JSON.parse(t);
    return v !== null && typeof v === 'object';
  } catch {
    return false;
  }
};

export const CheckinCalls: React.FC<CheckinCallsProps> = ({ userId, memberName }) => {
  const [calls, setCalls] = useState<ApiCheckinCall[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const memberFirst = memberName.split(' ')[0] || 'Member';

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    ropeteamApi
      .member(userId)
      .then((snap) => {
        if (!cancelled) setCalls(snap.checkinCalls ?? []);
      })
      .catch((e) => {
        // 403/404 just means "no ropeteam data for this member" — stay silent.
        if (!cancelled && !(e instanceof ApiError)) console.warn('[CheckinCalls]', e);
        if (!cancelled) setCalls([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Nothing to show (still loading, or this member has no synced calls).
  if (loading || calls.length === 0) return null;

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/5 p-4 md:p-5">
      <div className="flex items-center gap-2">
        <Phone size={15} className="text-primary-light" />
        <h4 className="n-h4 text-text-primary">Check-in calls</h4>
        <span className="ml-auto n-label-regular text-text-muted">{calls.length}</span>
      </div>

      <div className="flex flex-col gap-2">
        {calls.map((call) => {
          const open = expandedId === call.id;
          return (
            <div key={call.id} className="rounded-xl border border-white/[0.06] bg-white/[0.03]">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setExpandedId(open ? null : call.id)}
                className="flex w-full items-start gap-3 px-3.5 py-3 text-left"
              >
                <div className="min-w-0 flex-1">
                  <p className="n-label-regular text-text-muted">{timeAgo(call.ts)}</p>
                  <p
                    className={clsx(
                      'n-p3 mt-0.5 text-text-secondary',
                      !open && 'line-clamp-2',
                    )}
                  >
                    {call.summary || 'No recap — transcript only.'}
                  </p>
                </div>
                <ChevronDown
                  size={16}
                  className={clsx(
                    'mt-0.5 shrink-0 text-text-muted transition-transform',
                    open && 'rotate-180',
                  )}
                />
              </button>

              {open && call.transcript.length > 0 && (
                <div className="flex flex-col gap-2 border-t border-white/[0.06] px-3.5 py-3">
                  {call.transcript.filter((turn) => !isToolPayload(turn.text)).map((turn, i) => {
                    const isMember = turn.role === 'user';
                    return (
                      <div
                        key={i}
                        className={clsx('flex', isMember ? 'justify-end' : 'justify-start')}
                      >
                        <div
                          className={clsx(
                            'max-w-[85%] rounded-2xl px-3.5 py-2',
                            isMember
                              ? 'rounded-br-md border border-primary-border bg-primary-bg'
                              : 'rounded-bl-md border border-white/[0.08] bg-white/[0.05]',
                          )}
                        >
                          <p className="n-label-medium mb-0.5 uppercase tracking-wide text-text-muted">
                            {isMember ? memberFirst : 'Edo'}
                          </p>
                          <p className="whitespace-pre-wrap break-words n-p3 text-text-primary">
                            {turn.text}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default CheckinCalls;
