import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Crown, Eye, EyeOff, GitCommit, Loader2, Mail, Search, ShieldCheck, UserPlus, X } from 'lucide-react';
import * as CF from '../lib/collab-format.cjs';

/**
 * The Projects page "People" flow, on the desktop — the twin of the web's
 * CollaboratorsPanel + WorkPanel + ProjectAdminPanel, so the app the team
 * actually runs can manage collaboration without opening the web.
 *
 * It reuses the SAME endpoints, services and authorization as the web: every
 * write is a device-signed call the server authorizes by the enrolled member's
 * role. Nothing here decides permission — the panel only renders the controls
 * the server says are allowed:
 *   · Collaborators list is visible to anyone who may read the project; the
 *     Invite / approve / revoke controls appear only when the server-computed
 *     `canManage` (founder or org staff) is true, and even then a client that
 *     showed them anyway is refused on use.
 *   · Project settings load only for org owners/admins — the inspect endpoint
 *     answers non-staff with a refusal, and the section stays hidden.
 */

const api = () => (typeof window !== 'undefined' ? window.tokenAPI : undefined);
const day = (iso?: string): string => (iso ? String(iso).slice(0, 10) : '');
const isErr = (r: any): boolean => !r || !!r.error;

const STATUS_STYLE: Record<string, React.CSSProperties> = {
  active: { background: 'rgba(16,185,129,0.15)', color: '#6ee7b7' },
  requested: { background: 'rgba(56,189,248,0.15)', color: '#7dd3fc' },
  pending: { background: 'rgba(245,158,11,0.15)', color: '#fcd34d' },
  declined: { background: 'rgba(255,255,255,0.06)', color: 'var(--text-faint)' },
  revoked: { background: 'rgba(255,255,255,0.06)', color: 'var(--text-faint)' },
};

const iconBtn: React.CSSProperties = {
  display: 'grid',
  placeItems: 'center',
  width: 26,
  height: 26,
  borderRadius: 8,
  border: '1px solid var(--border)',
  background: 'var(--bg-elev)',
  color: 'var(--text-dim)',
  cursor: 'pointer',
};

function Badge({ status, label }: { status: string; label?: string }): React.ReactElement {
  const s = STATUS_STYLE[status] || STATUS_STYLE.revoked;
  return (
    <span
      style={{
        ...s,
        borderRadius: 6,
        padding: '1px 7px',
        fontSize: 10,
        textTransform: 'uppercase',
        letterSpacing: 0.4,
        whiteSpace: 'nowrap',
      }}
    >
      {/* An explicit label wins over the status word. The 'requested' access
          status renders as "asked to join"; a work row passes its own label so
          it never inherits that collaborator-access wording. */}
      {label ?? (status === 'requested' ? 'asked to join' : status)}
    </span>
  );
}

/** A short-lived inline note under a section — the desktop's toast idiom. */
function useNote(): [string | null, (m: string | null) => void] {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!note) return undefined;
    const t = setTimeout(() => setNote(null), 3500);
    return () => clearTimeout(t);
  }, [note]);
  return [note, setNote];
}

// ── Collaborators ───────────────────────────────────────────────────────────
function Collaborators({
  projectKey,
  projectName,
  myId,
}: {
  projectKey: string;
  projectName: string;
  myId: string | null;
}): React.ReactElement | null {
  const [panel, setPanel] = useState<any>(null);
  const [roster, setRoster] = useState<any[]>([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [note, setNote] = useNote();

  const load = useCallback(() => {
    void api()
      ?.peoplePanel({ projectKey })
      .then((r: any) => {
        if (isErr(r)) {
          setDenied(true);
          return;
        }
        setPanel(r);
      })
      .catch(() => setDenied(true));
  }, [projectKey]);

  useEffect(() => {
    load();
    void api()
      ?.peopleRoster()
      .then((r: any) => setRoster((r && r.members) || []))
      .catch(() => setRoster([]));
  }, [load]);

  const rows: any[] = panel?.collaborators || [];
  const canManage = panel?.canManage === true;

  const invitable = useMemo(
    () =>
      roster.filter(
        (u) =>
          u.status !== 'deactivated' &&
          u.id !== myId &&
          !rows.some((r) => r.memberId === u.id),
      ),
    [roster, rows, myId],
  );

  const invite = async (): Promise<void> => {
    if (!pick) return;
    setBusy(true);
    try {
      const r = await api()?.peopleInvite({ projectKey, memberId: pick });
      if (isErr(r)) throw new Error(r?.error || 'Could not invite them.');
      setNote('Invitation sent. They read nothing until they accept.');
      setPick('');
      load();
    } catch (e: any) {
      setNote(e?.message || 'Could not invite them.');
    } finally {
      setBusy(false);
    }
  };

  const decide = async (memberId: string, name: string, approve: boolean): Promise<void> => {
    setBusy(true);
    try {
      const r = await api()?.peopleDecide({ projectKey, memberId, approve });
      if (isErr(r)) throw new Error(r?.error || 'Could not answer that request.');
      setNote(
        approve
          ? `${name} can now read this project's decisions and specs.`
          : `Declined ${name}'s request. They still have no access.`,
      );
      load();
    } catch (e: any) {
      setNote(e?.message || 'Could not answer that request.');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (memberId: string, name: string, self: boolean): Promise<void> => {
    setBusy(true);
    try {
      const r = await api()?.peopleRevoke({ projectKey, memberId });
      if (isErr(r)) throw new Error(r?.error || 'Could not revoke access.');
      setNote(self ? `You left ${projectName}.` : `${name} can no longer read ${projectName}.`);
      load();
    } catch (e: any) {
      setNote(e?.message || 'Could not revoke access.');
    } finally {
      setBusy(false);
    }
  };

  if (denied) return null;

  return (
    <div className="card" style={{ marginTop: 0 }}>
      <p className="panel-sub" style={{ display: 'flex', alignItems: 'center', gap: 7, margin: '0 0 4px' }}>
        <UserPlus size={14} /> <strong style={{ color: 'var(--text)' }}>Collaborators</strong>
      </p>
      <p className="set-note" style={{ margin: '0 0 12px' }}>
        A collaborator can read {projectName}&rsquo;s decisions and specs — through the app and
        through their own Claude. They do not gain access to conversations, screenshots, or any other
        project.
      </p>

      {!panel ? (
        <p className="set-note">
          <Loader2 size={13} className="tms-spin" /> Loading collaborators…
        </p>
      ) : (
        <>
          {canManage && (
            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              <select
                value={pick}
                onChange={(e) => setPick(e.target.value)}
                aria-label="Person to invite"
                style={{ flex: 1 }}
              >
                <option value="">Invite someone…</option>
                {invitable.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name || u.email}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="diag-btn"
                onClick={() => void invite()}
                disabled={!pick || busy}
                style={{ padding: '6px 16px', opacity: !pick || busy ? 0.4 : 1 }}
              >
                Invite
              </button>
            </div>
          )}

          {rows.length === 0 ? (
            <p className="set-note">Nobody outside the project team yet.</p>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {rows.map((c) => {
                const self = !!myId && c.memberId === myId;
                const canLeave = self && (c.status === 'active' || c.status === 'pending');
                return (
                  <li
                    key={c.memberId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      padding: '5px 2px',
                      fontSize: 13,
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {c.name}
                        {self ? ' (you)' : ''}
                      </span>
                      <Badge status={c.status} />
                    </span>
                    {c.status === 'requested' && canManage ? (
                      <span style={{ display: 'flex', gap: 4 }}>
                        <button
                          type="button"
                          onClick={() => void decide(c.memberId, c.name, true)}
                          disabled={busy}
                          title="Approve this request"
                          aria-label={`Approve ${c.name}'s access request`}
                          style={{ ...iconBtn, color: '#6ee7b7' }}
                        >
                          <Check size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => void decide(c.memberId, c.name, false)}
                          disabled={busy}
                          title="Decline this request"
                          aria-label={`Decline ${c.name}'s access request`}
                          style={iconBtn}
                        >
                          <X size={14} />
                        </button>
                      </span>
                    ) : c.status !== 'revoked' && c.status !== 'declined' && (canManage || canLeave) ? (
                      <button
                        type="button"
                        onClick={() => void revoke(c.memberId, c.name, self && !canManage)}
                        disabled={busy}
                        title={self && !canManage ? 'Leave this project' : 'Revoke access'}
                        aria-label={self && !canManage ? 'Leave this project' : `Revoke ${c.name}'s access`}
                        style={iconBtn}
                      >
                        <X size={14} />
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="set-note" style={{ marginTop: 12 }}>
            Revoking stops new access immediately, including access they would otherwise have through
            a shared team. It cannot recall context their Claude has already read.
          </p>
          {note && <p className="set-note" style={{ marginTop: 8, color: 'var(--accent-text)' }}>{note}</p>}
        </>
      )}
    </div>
  );
}

// ── Work on this project ──────────────────────────────────────────────────────
function Work({ projectKey }: { projectKey: string }): React.ReactElement | null {
  const [changes, setChanges] = useState<any>(null);
  const [denied, setDenied] = useState(false);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<any>(null);

  useEffect(() => {
    setChanges(null);
    setDenied(false);
    setResult(null);
    void api()
      ?.peopleChanges({ projectKey })
      .then((r: any) => (isErr(r) ? setDenied(true) : setChanges(r)))
      .catch(() => setDenied(true));
  }, [projectKey]);

  const ask = async (): Promise<void> => {
    const q = query.trim();
    if (!q) return;
    setResult('loading');
    try {
      const r = await api()?.peopleAttribution({ projectKey, feature: q, member: q });
      setResult(isErr(r) ? null : r);
    } catch {
      setResult(null);
    }
  };

  if (denied) return null;

  const commits: any[] = changes?.commits || [];
  const inProgress: any[] = changes?.inProgress || [];

  return (
    <div className="card" style={{ marginTop: 12 }}>
      <p className="panel-sub" style={{ display: 'flex', alignItems: 'center', gap: 7, margin: '0 0 4px' }}>
        <GitCommit size={14} /> <strong style={{ color: 'var(--text)' }}>Work on this project</strong>
      </p>
      <p className="set-note" style={{ margin: '0 0 12px' }}>
        Commit metadata and change sizes only — the code itself stays in each member&rsquo;s own
        checkout, and diffs are read there (Workbench or git), never here.
      </p>

      {changes === null ? (
        <p className="set-note">
          <Loader2 size={13} className="tms-spin" /> Loading changes…
        </p>
      ) : (
        <>
          {inProgress.length > 0 && (
            <ul style={{ listStyle: 'none', margin: '0 0 12px', padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {inProgress.map((w) => (
                <li key={w.memberId} style={{ fontSize: 13 }}>
                  <Badge status="requested" label={CF.workBadgeLabel()} />{' '}
                  <span style={{ fontWeight: 600 }}>{w.memberName}</span>
                  <span className="set-note">
                    {' '}— {w.files} file(s), +{w.added} −{w.removed}, measured {day(w.at)}
                    {w.sessionTitle ? ` · ${w.sessionTitle}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {changes.workDetail === false && (
            <p className="set-note" style={{ marginBottom: 12 }}>
              In-flight sizes are not collected — the organization has work detail off.
            </p>
          )}
          {commits.length === 0 ? (
            <p className="set-note" style={{ marginBottom: 12 }}>No commits recorded yet.</p>
          ) : (
            <ul style={{ listStyle: 'none', margin: '0 0 12px', padding: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
              {commits.slice(0, 8).map((c) => (
                <li key={c.sha} style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13 }}>
                  <code style={{ fontFamily: 'var(--mono)', fontSize: 11, background: 'rgba(255,255,255,0.08)', padding: '0 4px', borderRadius: 4 }}>
                    {String(c.sha).slice(0, 8)}
                  </code>
                  <span style={{ fontWeight: 600 }}>{c.memberName}</span>
                  <span className="set-note" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.sessionTitle || 'committed work'} · {day(c.at)}
                    {c.branch ? ` · ${c.branch}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void ask()}
          placeholder="Who worked on… (a feature, or a person)"
          style={{ flex: 1 }}
        />
        <button
          type="button"
          onClick={() => void ask()}
          className="diag-btn"
          aria-label="Ask who worked on this"
          style={{ padding: '7px 12px' }}
        >
          <Search size={14} />
        </button>
      </div>

      {result === 'loading' ? (
        <p className="set-note" style={{ marginTop: 8 }}>
          <Loader2 size={13} className="tms-spin" /> Checking the evidence…
        </p>
      ) : result ? (
        <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
          {result.feature &&
            (result.feature.matched ? (
              result.feature.members.map((m: any) => (
                <div key={m.memberId} style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 12px' }}>
                  <span
                    style={{
                      marginRight: 8,
                      borderRadius: 6,
                      padding: '1px 7px',
                      fontSize: 10,
                      textTransform: 'uppercase',
                      letterSpacing: 0.4,
                      ...(m.confidence === 'confirmed'
                        ? { background: 'rgba(16,185,129,0.15)', color: '#6ee7b7' }
                        : { background: 'rgba(245,158,11,0.15)', color: '#fcd34d' }),
                    }}
                    title={
                      m.confidence === 'confirmed'
                        ? 'A commit or a validated decision citation stands behind this.'
                        : 'Session text matches, but nothing committed — a lead, not a fact.'
                    }
                  >
                    {m.confidence}
                  </span>
                  <span style={{ fontWeight: 600 }}>{m.memberName}</span>
                  <span className="set-note">
                    {' '}—{' '}
                    {m.basis.committedSessions > 0 && `${m.basis.committedSessions} committed session(s)`}
                    {m.basis.committedSessions > 0 && m.basis.decisionCitations > 0 && ', '}
                    {m.basis.decisionCitations > 0 && `${m.basis.decisionCitations} decision citation(s)`}
                    {m.basis.committedSessions === 0 &&
                      m.basis.decisionCitations === 0 &&
                      `${m.basis.matchedSessions} matched session(s), nothing committed`}
                    ; last active {day(m.lastActiveAt)}
                    {m.inProgress ? ` · mid-change now (+${m.inProgress.added} −${m.inProgress.removed})` : ''}
                  </span>
                  {m.files && m.files.length > 0 && (
                    <div className="set-note" style={{ marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {m.files.join(', ')}
                      {m.moreFiles ? ` (+${m.moreFiles} more)` : ''}
                    </div>
                  )}
                </div>
              ))
            ) : (
              <p className="set-note">
                No recorded session, commit or decision matches “{query.trim()}”. Nobody is guessed —
                absence of evidence is the answer.
              </p>
            ))}
          {result.member?.resolution === 'ok' && result.member.work && (
            <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '8px 12px' }}>
              <span style={{ fontWeight: 600 }}>{result.member.memberName}</span>
              <span className="set-note">
                {' '}— {result.member.work.totals.sessions} session(s),{' '}
                {result.member.work.totals.commits} commit(s), active{' '}
                {day(result.member.work.firstActiveAt)} → {day(result.member.work.lastActiveAt)}
                {result.member.work.inProgress
                  ? ` · currently +${result.member.work.inProgress.added} −${result.member.work.inProgress.removed} uncommitted`
                  : ''}
              </span>
            </div>
          )}
          {result.member?.resolution === 'ambiguous' && (
            <p className="set-note">
              More than one person matches: {(result.member.candidates || []).join(', ')} — use a
              fuller name.
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

// ── Project settings (owner/admin) ────────────────────────────────────────────
function Settings({ projectKey, isStaff }: { projectKey: string; isStaff: boolean }): React.ReactElement | null {
  const [view, setView] = useState<any>(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useNote();

  const load = useCallback(() => {
    // Non-staff never call inspect — the server would refuse it, and NOT calling
    // it is what keeps the admin card from ever mounting (so it cannot flash).
    if (!CF.projectSettingsVisible(isStaff)) return;
    void api()
      ?.peopleAdmin({ projectKey })
      .then((r: any) => {
        // Defence in depth: even for a client that mislabels its role, a refusal
        // hides the section — the server is the boundary, this is convenience.
        if (isErr(r)) {
          setHidden(true);
          return;
        }
        setView(r);
        setPick(r.founder?.memberId ?? '');
      })
      .catch(() => setHidden(true));
  }, [projectKey, isStaff]);

  useEffect(() => {
    setConfirming(false);
    load();
  }, [load]);

  // Owner/admin only, decided BEFORE the first paint — a non-staff member never
  // sees the amber card flash. Mirrors the web's `if (!isStaff) return null`.
  if (!CF.projectSettingsVisible(isStaff)) return null;
  if (hidden) return null;

  const toggleDiscoverable = async (): Promise<void> => {
    if (!view) return;
    setBusy(true);
    try {
      const next = await api()?.peopleSetDiscoverable({ projectKey, discoverable: !view.discoverable });
      if (isErr(next)) throw new Error(next?.error || 'Could not change discovery.');
      setView(next);
      setNote(
        next.discoverable
          ? 'Discovery on — members outside the project can now find it and request access.'
          : 'Discovery off — the project is hidden from non-members again.',
      );
    } catch (e: any) {
      setNote(e?.message || 'Could not change discovery.');
    } finally {
      setBusy(false);
    }
  };

  const applyFounder = async (): Promise<void> => {
    if (!view || !pick || pick === view.founder?.memberId) return;
    setBusy(true);
    try {
      const next = await api()?.peopleSetFounder({
        projectKey,
        memberId: pick,
        expectedCurrentFounder: view.founder?.memberId ?? null,
      });
      if (isErr(next)) throw new Error(next?.error || 'Could not set the founder.');
      setView(next);
      setConfirming(false);
      setNote(`Founder set to ${next.founder?.name ?? pick}. They now have native access.`);
    } catch (e: any) {
      setConfirming(false);
      setNote(e?.message || 'Could not set the founder.');
      load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="card"
      style={{ marginTop: 12, borderColor: 'color-mix(in oklab, var(--amber) 30%, var(--border))' }}
    >
      <p className="panel-sub" style={{ display: 'flex', alignItems: 'center', gap: 7, margin: '0 0 4px' }}>
        <ShieldCheck size={14} color="var(--amber)" />{' '}
        <strong style={{ color: 'var(--text)' }}>Project settings (owner/admin)</strong>
      </p>
      <p className="set-note" style={{ margin: '0 0 12px' }}>
        These two settings control access. The <strong>founder</strong> is the one member with native
        read access without a grant; <strong>discovery</strong> controls whether people outside the
        project can find and request it.
      </p>

      {view === null ? (
        <p className="set-note">
          <Loader2 size={13} className="tms-spin" /> Loading settings…
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Discoverability */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ fontSize: 13, minWidth: 0 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                {view.discoverable ? (
                  <Eye size={14} color="#6ee7b7" />
                ) : (
                  <EyeOff size={14} color="var(--text-dim)" />
                )}
                Discovery is {view.discoverable ? 'ON' : 'OFF'}
              </span>
              <span className="set-note">
                {view.discoverable
                  ? 'Non-members can see this project by name and request access. No context is exposed until you approve.'
                  : 'Hidden from non-members. Only granted members, the founder and org staff can see it.'}
              </span>
            </div>
            <button
              type="button"
              className="diag-btn"
              onClick={() => void toggleDiscoverable()}
              disabled={busy}
              style={{ flexShrink: 0, padding: '6px 14px', opacity: busy ? 0.4 : 1 }}
            >
              {view.discoverable ? 'Turn off' : 'Turn on'}
            </button>
          </div>

          {/* Founder */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, marginBottom: 4 }}>
              <Crown size={14} color="var(--amber)" /> Founder
              <span className="set-note">
                {view.founder ? `— currently ${view.founder.name}` : '— not set (legacy project)'}
              </span>
            </span>
            <p className="set-note" style={{ margin: '0 0 8px' }}>
              The founder has native read access to this project without a grant. Choose someone who
              genuinely worked on it. Everyone else uses explicit grants.
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <select
                value={pick}
                onChange={(e) => {
                  setPick(e.target.value);
                  setConfirming(false);
                }}
                style={{ flex: 1 }}
              >
                <option value="">Select a member…</option>
                {view.members.map((m: any) => (
                  <option key={m.memberId} value={m.memberId}>
                    {m.name}
                    {m.isFounder ? ' (current founder)' : ''}
                  </option>
                ))}
              </select>
              {confirming ? (
                <button
                  type="button"
                  className="diag-btn"
                  onClick={() => void applyFounder()}
                  disabled={busy}
                  style={{
                    flexShrink: 0,
                    padding: '6px 14px',
                    background: 'color-mix(in oklab, var(--amber) 20%, transparent)',
                    borderColor: 'color-mix(in oklab, var(--amber) 40%, transparent)',
                    color: 'var(--amber)',
                  }}
                >
                  Confirm change
                </button>
              ) : (
                <button
                  type="button"
                  className="diag-btn"
                  onClick={() => setConfirming(true)}
                  disabled={busy || !pick || pick === view.founder?.memberId}
                  style={{ flexShrink: 0, padding: '6px 14px', opacity: busy || !pick || pick === view.founder?.memberId ? 0.4 : 1 }}
                >
                  Set founder
                </button>
              )}
            </div>
            {confirming && (
              <p className="set-note" style={{ marginTop: 8, color: 'var(--amber)' }}>
                This gives {view.members.find((m: any) => m.memberId === pick)?.name ?? 'this member'}{' '}
                native read access to the project. Confirm to apply.
              </p>
            )}
          </div>
          {note && <p className="set-note" style={{ color: 'var(--accent-text)' }}>{note}</p>}
        </div>
      )}
    </div>
  );
}

/**
 * Invitations awaiting THIS member's yes/no — the desktop twin of the web's
 * PendingInvitations banner. Shown above the Projects list so an invited member
 * can accept without opening the web. Accepting turns the pending grant active
 * server-side; `onAccepted` refreshes the Projects list so the now-readable
 * project appears (it has no local sessions of its own).
 */
export function PendingInvitations({ onAccepted }: { onAccepted?: () => void }): React.ReactElement | null {
  const [pending, setPending] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useNote();

  const load = useCallback(() => {
    // An empty projectKey asks only for `mine` — the caller's own grants.
    void api()
      ?.peoplePanel({ projectKey: '' })
      .then((r: any) => setPending(isErr(r) ? [] : CF.pendingInvitations(r.mine)))
      .catch(() => setPending([]));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const respond = async (g: any, accept: boolean): Promise<void> => {
    setBusy(true);
    try {
      const r = await api()?.peopleRespond({ projectKey: g.projectKey, accept });
      if (isErr(r)) throw new Error(r?.error || 'Could not answer the invitation.');
      setNote(
        accept
          ? `You joined ${g.projectName}. It’s now in your projects below.`
          : `Declined the invitation to ${g.projectName}.`,
      );
      load();
      if (accept) onAccepted?.();
    } catch (e: any) {
      setNote(e?.message || 'Could not answer the invitation.');
    } finally {
      setBusy(false);
    }
  };

  if (!pending || pending.length === 0) return null;

  return (
    <div
      className="card"
      style={{
        marginBottom: 14,
        borderColor: 'color-mix(in oklab, var(--accent, #7dd3fc) 30%, var(--border))',
      }}
    >
      <p className="panel-sub" style={{ display: 'flex', alignItems: 'center', gap: 7, margin: '0 0 4px' }}>
        <Mail size={14} /> <strong style={{ color: 'var(--text)' }}>Project invitations</strong>
      </p>
      <p className="set-note" style={{ margin: '0 0 12px' }}>
        You’ve been invited to collaborate. Accepting lets you (and your Claude) read the project’s
        decisions and specs — nothing else.
      </p>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {pending.map((g) => (
          <li
            key={g.projectKey}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 13 }}
          >
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              <strong>{g.projectName}</strong>
              {g.note ? <span className="set-note"> — “{g.note}”</span> : null}
            </span>
            <span style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                className="diag-btn"
                onClick={() => void respond(g, true)}
                disabled={busy}
                style={{ padding: '5px 14px', fontSize: 12 }}
              >
                Accept
              </button>
              <button
                type="button"
                className="diag-btn"
                onClick={() => void respond(g, false)}
                disabled={busy}
                style={{ padding: '5px 12px', fontSize: 12 }}
              >
                Decline
              </button>
            </span>
          </li>
        ))}
      </ul>
      {note && <p className="set-note" style={{ marginTop: 10, color: 'var(--accent-text)' }}>{note}</p>}
    </div>
  );
}

/** The three sections, stacked — mounted under a project row when "People" is open. */
export default function ProjectPeople({
  projectKey,
  projectName,
  myId,
  isStaff,
}: {
  projectKey: string;
  projectName: string;
  myId: string | null;
  isStaff: boolean;
}): React.ReactElement {
  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      <Collaborators projectKey={projectKey} projectName={projectName} myId={myId} />
      <Work projectKey={projectKey} />
      <Settings projectKey={projectKey} isStaff={isStaff} />
    </div>
  );
}
