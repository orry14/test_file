import React, { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  Bot,
  Check,
  CheckCircle2,
  Info,
  ListPlus,
  Loader2,
  Send,
  Sparkles,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser, selectIsAdmin } from '@store/slices/userSlice';
import { startTwinCall } from '@store/slices/callSlice';
import {
  twinApi,
  type ApiCheckin,
  type ApiTaskSuggestion,
  type ApiTwin,
  type ApiTwinMessage,
} from '@services/api';
import { TwinSetup } from '@components/Twin/TwinSetup';
import ConfirmDialog from '@components/Feedback/ConfirmDialog';

const POLL_MS = 8_000;

/**
 * The twin conversation — REAL thread from the API (twin_message docs), the
 * daily check-in flow (start → talk → complete with a summary), and pending
 * task suggestions with dismissal memory. When the Omniagent platform isn't
 * configured yet, member turns still persist and the page says so honestly —
 * no scripted fake replies (the old twinEngine mock is gone).
 */
export const Twin: React.FC = () => {
  const dispatch = useAppDispatch();
  const user = useAppSelector(selectCurrentUser);
  // Talking to an avatar is a team-member feature — admins never see the launcher.
  const isAdmin = useAppSelector(selectIsAdmin);
  const [twin, setTwin] = useState<ApiTwin | null | undefined>(undefined);
  const [messages, setMessages] = useState<ApiTwinMessage[]>([]);
  const [checkin, setCheckin] = useState<ApiCheckin | null>(null);
  const [suggestions, setSuggestions] = useState<ApiTaskSuggestion[]>([]);
  const [draft, setDraft] = useState('');
  const [summaryDraft, setSummaryDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [provisioning, setProvisioning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The suggestion the bin has armed. Dismissal is remembered server-side — the
  // twin never suggests it again — so it gets a confirmation like any delete.
  const [pendingDismiss, setPendingDismiss] = useState<ApiTaskSuggestion | null>(null);
  const [dismissing, setDismissing] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const firstName = user?.name.split(' ')[0] ?? 'there';

  const refresh = useCallback(async () => {
    const [t, msgs, sugg, todayCheckin] = await Promise.all([
      twinApi.get(),
      twinApi.messages(),
      twinApi.suggestions(),
      // The server decides what "today" is (team timezone) — a client-side
      // date here showed yesterday's state around midnight (UTC vs IST).
      twinApi.checkinToday(),
    ]);
    setTwin(t);
    setMessages(msgs);
    setSuggestions(sugg);
    setCheckin(todayCheckin);
  }, []);

  useEffect(() => {
    refresh().catch((err) =>
      setError(err instanceof Error ? err.message : 'Could not load the twin'),
    );
  }, [refresh]);

  // Tail-poll for new turns (voice mirrors / future twin replies).
  useEffect(() => {
    const id = setInterval(() => {
      setMessages((current) => {
        const after = current[current.length - 1]?.createdAt;
        twinApi
          .messages(after)
          .then((fresh) => {
            if (!fresh.length) return;
            setMessages((prev) => {
              const seen = new Set(prev.map((m) => m.id));
              return [...prev, ...fresh.filter((m) => !seen.has(m.id))];
            });
          })
          .catch(() => undefined);
        return current;
      });
    }, POLL_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const platformLive = twin?.status === 'ready';
  const checkinActive = checkin?.status === 'in_progress';
  const checkinDone = checkin?.status === 'completed';

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    setBusy(true);
    try {
      const { message, reply } = await twinApi.send(text);
      setMessages((prev) => [...prev, message, ...(reply ? [reply] : [])]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send');
    } finally {
      setBusy(false);
    }
  };

  const startCheckin = async () => {
    try {
      setCheckin(await twinApi.startCheckin());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the check-in');
    }
  };

  /** Admin one-click provisioning — creates the leader twin on Omniagent. */
  const provisionTwin = async () => {
    setProvisioning(true);
    setError(null);
    try {
      setTwin(await twinApi.provision());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Provisioning failed');
      // Refresh so a stored `failed` status (with reason) shows in the banner.
      twinApi.get().then(setTwin).catch(() => undefined);
    } finally {
      setProvisioning(false);
    }
  };

  const completeCheckin = async () => {
    const summary = summaryDraft.trim();
    if (!summary) return;
    try {
      setCheckin(await twinApi.completeCheckin(summary));
      setSummaryDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete the check-in');
    }
  };

  /** Resolves a suggestion; reports whether it stuck, so a failed dismiss can
   *  keep its confirmation dialog open instead of silently closing. */
  const resolveSuggestion = async (id: string, action: 'accept' | 'dismiss'): Promise<boolean> => {
    try {
      await (action === 'accept' ? twinApi.acceptSuggestion(id) : twinApi.dismissSuggestion(id));
      setSuggestions((prev) => prev.filter((s) => s.id !== id));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the suggestion');
      return false;
    }
  };

  const blockers = checkin?.blockers ?? [];

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5">
      {/* Header */}
      <div className="flex items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <p className="eyebrow">Twin</p>
          <h1 className="h-title text-text-primary">Your daily check-in.</h1>
          <p className="n-p2 mt-1 text-text-secondary">
            Tell the twin what you got done and what's in the way — it becomes your status, no forms.
          </p>
        </div>
        {platformLive && !isAdmin && (
          <button
            type="button"
            onClick={() => dispatch(startTwinCall())}
            title="Video call your twin — ask anything, lip-synced avatar"
            className="n-btn n-btn-primary n-btn-text shrink-0"
          >
            <Video size={16} className="mr-2" />
            Call twin
          </button>
        )}
      </div>

      {/* Platform status — honest, never fake. Admins can provision from here. */}
      {twin !== undefined && !platformLive && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-3">
          <div className="flex items-start gap-3">
            <Info size={16} className="mt-0.5 shrink-0 text-primary-light" />
            <p className="n-p3 text-text-secondary">
              The twin's brain isn't connected yet
              {twin?.status === 'failed' ? ` (last attempt failed: ${twin.failureReason})` : ''} —
              everything you write here is saved and feeds your check-in.
              {user?.role === 'admin'
                ? ' Connect it once the Omniagent key is set:'
                : ' Ask your admin to connect it.'}
            </p>
          </div>
          {user?.role === 'admin' && (
            <button
              type="button"
              disabled={provisioning}
              onClick={provisionTwin}
              className="n-btn n-btn-primary n-btn-sm shrink-0"
            >
              {provisioning ? (
                <Loader2 size={13} className="mr-1.5 animate-spin" />
              ) : (
                <Sparkles size={13} className="mr-1.5" />
              )}
              {twin?.status === 'failed' ? 'Retry connect' : 'Connect twin'}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between rounded-xl border border-error-border bg-error-bg px-4 py-3">
          <span className="n-p3 text-error">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss"
            className="grid h-7 w-7 place-items-center rounded-lg text-error hover:bg-white/5"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Check-in state card */}
      <div
        className={clsx(
          'rounded-2xl border p-5',
          checkinDone
            ? 'border-success-border bg-success-bg'
            : 'border-primary-border bg-primary-bg',
        )}
      >
        {checkinDone ? (
          <div className="flex items-start gap-3">
            <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" />
            <div>
              <p className="n-p3-medium text-text-primary">Checked in for today</p>
              <p className="mt-1 n-p3 text-text-secondary">“{checkin?.summary}”</p>
              {blockers.length > 0 && (
                <p className="mt-1 n-label-regular text-text-muted">
                  {blockers.length} blocker{blockers.length > 1 ? 's' : ''} flagged for your manager.
                </p>
              )}
            </div>
          </div>
        ) : checkinActive ? (
          <div className="flex flex-col gap-3">
            <p className="n-p3-medium text-text-primary">
              Check-in in progress — tell the twin about your day below, then wrap up:
            </p>
            <div className="flex gap-2">
              <input
                value={summaryDraft}
                onChange={(e) => setSummaryDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    completeCheckin();
                  }
                }}
                placeholder="One-line summary of your day…"
                className="min-w-0 flex-1 rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 n-p3 text-text-primary placeholder-text-dim focus:border-primary-border focus:outline-none"
              />
              <button
                type="button"
                onClick={completeCheckin}
                disabled={!summaryDraft.trim()}
                className="n-btn n-btn-primary n-btn-sm shrink-0"
              >
                Complete
              </button>
            </div>
            {blockers.length > 0 && (
              <p className="n-label-regular text-text-muted">
                Flagged so far: {blockers.map((b) => `“${b.text.slice(0, 40)}…”`).join(' · ')}
              </p>
            )}
          </div>
        ) : (
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-primary-light">
              <Sparkles size={16} />
              <span className="n-p3-medium text-text-primary">
                Ready for today's 3-minute check-in, {firstName}?
              </span>
            </div>
            <button type="button" onClick={startCheckin} className="n-btn n-btn-primary n-btn-sm">
              Start check-in
            </button>
          </div>
        )}
      </div>

      {/* Pending suggestions — dismissal memory means "No" is forever */}
      {suggestions.length > 0 && (
        <div className="flex flex-col gap-2">
          <h2 className="n-label-semibold uppercase tracking-wide text-text-muted">
            Suggested tasks
          </h2>
          {suggestions.map((s) => (
            <div
              key={s.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] px-4 py-3"
            >
              <div className="min-w-0">
                <p className="truncate n-p3-medium text-text-primary">{s.title}</p>
                {s.notes && <p className="truncate n-label-regular text-text-muted">{s.notes}</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  onClick={() => resolveSuggestion(s.id, 'accept')}
                  className="n-btn n-btn-primary n-btn-sm"
                >
                  <ListPlus size={13} className="mr-1" />
                  Add task
                </button>
                {/* Arms the confirmation — dismisses nothing on its own. */}
                <button
                  type="button"
                  onClick={() => setPendingDismiss(s)}
                  aria-label={`Dismiss “${s.title}”`}
                  title="Won't be suggested again"
                  className="n-btn n-btn-secondary n-btn-sm"
                >
                  <Trash2 size={13} className="mr-1" />
                  No need
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Thread */}
      <div className="flex min-h-[280px] flex-col gap-2 rounded-2xl border border-white/10 bg-white/5 p-4">
        {messages.length === 0 ? (
          <div className="grid flex-1 place-items-center py-10 text-center">
            <div>
              <Bot size={26} className="mx-auto mb-2 text-text-muted" />
              <p className="n-p3 text-text-secondary">
                No conversation yet — start your check-in or just say what you're working on.
              </p>
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={clsx('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}
            >
              <div
                className={clsx(
                  'max-w-[85%] rounded-2xl px-3.5 py-2',
                  m.role === 'user'
                    ? 'rounded-br-md border border-primary-border bg-primary-bg'
                    : 'rounded-bl-md border border-white/[0.08] bg-white/[0.05]',
                )}
              >
                <p className="whitespace-pre-wrap break-words n-p3 text-text-primary">{m.text}</p>
                <p className="mt-1 flex items-center gap-1.5 n-label-regular text-text-dim">
                  {m.kind === 'checkin' && <Check size={10} />}
                  {new Date(m.createdAt).toLocaleTimeString('en-GB', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                  {m.via === 'voice' && ' · voice'}
                </p>
              </div>
            </div>
          ))
        )}
        <div ref={bottomRef} />
      </div>

      {/* Digital twin setup — assign an agent (yours; admins: anyone's) */}
      <TwinSetup />

      {/* Composer */}
      <form onSubmit={send} className="flex items-center gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            checkinActive ? 'What did you get done? Anything blocking you?' : 'Message your twin…'
          }
          className="min-w-0 flex-1 rounded-2xl border border-white/10 bg-white/5 px-4 py-3 n-p3 text-text-primary placeholder-text-dim focus:border-primary-border focus:outline-none"
        />
        <button
          type="submit"
          disabled={!draft.trim() || busy}
          aria-label="Send"
          className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-primary text-background transition-opacity disabled:opacity-40"
        >
          {busy ? <Loader2 size={17} className="animate-spin" /> : <Send size={17} />}
        </button>
      </form>

      {/* Dismiss-suggestion confirmation */}
      {pendingDismiss && (
        <ConfirmDialog
          title="Dismiss suggestion"
          message={
            <>
              Dismiss{' '}
              <span className="n-p3-medium text-text-primary">{pendingDismiss.title}</span>? Your
              twin remembers this and won’t suggest it again.
            </>
          }
          confirmLabel="Dismiss it"
          busyLabel="Dismissing…"
          busy={dismissing}
          onClose={() => setPendingDismiss(null)}
          onConfirm={async () => {
            setDismissing(true);
            const ok = await resolveSuggestion(pendingDismiss.id, 'dismiss');
            setDismissing(false);
            if (ok) setPendingDismiss(null);
          }}
        />
      )}
    </div>
  );
};

export default Twin;