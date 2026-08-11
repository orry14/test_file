import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Check, Download, Eye, EyeOff, FileUp, Loader2, Mail, Pencil, Plus, Search,
  Trash2, Upload, UserCheck, UserPlus, Users, X,
} from 'lucide-react';
import { WinHeader } from './WinChrome';
import ClimbPanel from './ClimbPanel';

// The web's Roles + Teams pages on the desktop, over the device door. Writes
// call the same server methods the web does; the enrolled role authorizes.

const ROLE_ORDER = { owner: 0, admin: 1, manager: 2, member: 3 };

function useRoster() {
  const [members, setMembers] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    window.tokenAPI.syncMembersList()
      .then((r) => {
        if (r && r.error) setError('Couldn’t load the roster right now.');
        else { setError(null); setMembers(r.members || []); }
      })
      .catch(() => setError('Couldn’t load the roster right now.'));
  }, []);
  useEffect(() => { load(); }, [load]);
  return { members, error, reload: load };
}

function useTeams() {
  const [teams, setTeams] = useState<any[] | null>(null);
  const load = useCallback(() => {
    window.tokenAPI.syncMyTeams()
      .then((r) => setTeams(r.teams || []))
      .catch(() => setTeams([]));
  }, []);
  useEffect(() => { load(); }, [load]);
  return { teams, reload: load };
}

async function op(body: any) {
  const r = await window.tokenAPI.syncAdminOp(body);
  if (!r || !r.ok) throw new Error((r && r.error) || 'The server refused that change.');
  return r.data;
}

function PeopleTab({ isAdmin, myId, goto, roster, teams, onChanged }: { isAdmin?: boolean; myId?: string; goto?: (mode: string, arg?: any, tab?: string) => void; roster: any; teams?: any[] | null; onChanged: () => void }) {
  const { members, error } = roster;
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<any>(null);

  const act = async (id: string, body: any) => {
    setBusyId(id); setNote(null);
    try { await op(body); onChanged(); }
    catch (e) { setNote(e.message); }
    finally { setBusyId(null); }
  };

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = [...(members || [])].sort(
      (a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || a.name.localeCompare(b.name),
    );
    if (!q) return all;
    return all.filter((m) => [m.name, m.email, m.role, ...(m.teams || [])].join(' ').toLowerCase().includes(q));
  }, [members, query]);

  if (error) return <div className="empty">{error}</div>;
  if (members === null) return <div className="empty">Loading the roster…</div>;
  return (
    <>
      <div className="ppl-search">
        <Search size={14} aria-hidden />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, email, role or team" />
      </div>
      {note && <p className="ppl-note">{note}</p>}
      <table className="ppl-table">
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Teams</th>{isAdmin && <th />}</tr></thead>
        <tbody>
          {shown.map((m: any) => {
            const self = m.id === myId;
            const editable = isAdmin && !self && m.role !== 'owner';
            return (
              <tr key={m.id}>
                <td className="ppl-name" onClick={() => goto && goto('dashboard', m.id, 'roles')}>
                  <span className="ppl-who"><Avatar name={m.name} avatarUrl={m.avatarUrl || m.avatarDataUrl} size={24} />{m.name}</span>
                </td>
                <td className="ppl-dim">{m.email}</td>
                <td>
                  {editable ? (
                    <select
                      className="ppl-select"
                      value={m.role}
                      disabled={busyId === m.id}
                      onChange={(e) => act(m.id, { op: 'role-set', userId: m.id, role: e.target.value })}
                    >
                      <option value="admin">admin</option>
                      <option value="member">member</option>
                    </select>
                  ) : (
                    <span className={`ppl-role ppl-role-${m.role}`}>{m.role}{self ? ' · you' : ''}</span>
                  )}
                </td>
                <td className="ppl-dim">{(m.teams || []).join(', ') || '—'}</td>
                {isAdmin && (
                  <td className="ppl-actions">
                    {!self && (
                      <button
                        type="button"
                        className={'ppl-x' + (m.hideFromPeers ? ' on' : '')}
                        title={m.hideFromPeers
                          ? 'Hidden from teammates — only their manager and admins see this work'
                          : 'Hide this person’s work from teammates'}
                        disabled={busyId === m.id}
                        onClick={() => act(m.id, { op: 'user-hide-set', userId: m.id, hidden: !m.hideFromPeers })}
                      >{m.hideFromPeers ? <EyeOff size={13} /> : <Eye size={13} />}</button>
                    )}
                    {editable && (
                      <button
                        type="button"
                        className="ppl-x"
                        title="Remove from roster (they can sign back in later)"
                        disabled={busyId === m.id}
                        onClick={() => setPendingRemoval(m)}
                      ><Trash2 size={13} /></button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="ppl-count">{shown.length} of {members.length} people</p>
      {pendingRemoval && (
        <ConfirmDialog
          title="Remove from roster"
          message={<>
            Remove <strong>{pendingRemoval.name}</strong> from the roster and their teams? Their
            work is untouched, and signing in again puts them back on the roster.
          </>}
          confirmLabel="Remove" busyLabel="Removing…" busy={busyId === pendingRemoval.id}
          onClose={() => setPendingRemoval(null)}
          onConfirm={async () => {
            await act(pendingRemoval.id, { op: 'user-remove', userId: pendingRemoval.id });
            setPendingRemoval(null);
          }}
        />
      )}
    </>
  );
}

// ── Teams pane — the web's admin Teams page, one section at a time ──────────

const TEAM_COLORS = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9'];
const NO_EXCLUDE = new Set<string>();

function hashStr(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function teamColor(team: any) {
  return TEAM_COLORS[hashStr(team.id) % TEAM_COLORS.length];
}

function teamInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase();
}

function personInitials(name?: string) {
  return (name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
}

// Initials were the ONLY thing this ever drew, so a member with a photo showed
// letters on every roster, team and reporting-line row. The photo rides the
// same records the Climb already reads it from.
function Avatar({ name, size = 36, avatarUrl }: { name?: string; size?: number; avatarUrl?: string }) {
  const box = {
    width: size,
    height: size,
    fontSize: Math.max(9, Math.round(size * 0.32)),
  };
  if (avatarUrl) {
    return <img className="tms-avatar" style={box} src={avatarUrl} alt="" />;
  }
  return (
    <span className="tms-avatar" style={box}>{personInitials(name)}</span>
  );
}

function AvatarStack({ members, max = 2 }: { members: any[]; max?: number }) {
  if (members.length === 0) return null;
  const shown = members.slice(0, max);
  const extra = members.length - shown.length;
  return (
    <span className="tms-stack">
      {shown.map((m: any) => <Avatar key={m.id} name={m.name} avatarUrl={m.avatarUrl || m.avatarDataUrl} size={22} />)}
      {extra > 0 && <span className="tms-stack-extra">+{extra}</span>}
    </span>
  );
}

function Sparkline({ values }: { values: number[] }) {
  const w = 64; const h = 26; const pad = 2;
  const pts = values.length === 1 ? [values[0], values[0]] : values;
  const max = Math.max(...pts); const min = Math.min(...pts);
  const span = max - min || 1;
  const step = (w - pad * 2) / (pts.length - 1);
  const d = pts
    .map((v, i) => `${(pad + i * step).toFixed(1)},${(h - pad - ((v - min) / span) * (h - pad * 2)).toFixed(1)}`)
    .join(' ');
  return (
    <svg className="tms-spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <polyline points={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function StatCard({ icon: Icon, label, value, caption, amber, spark }: { icon: any; label: React.ReactNode; value: React.ReactNode; caption?: React.ReactNode; amber?: boolean; spark: number[] }) {
  return (
    <div className={'tms-stat' + (amber ? ' amber' : '')}>
      <div className="tms-stat-top">
        <span className="tms-stat-icon"><Icon size={15} /></span>
        <Sparkline values={spark} />
      </div>
      <div className="tms-stat-value">{value}</div>
      <div className="tms-stat-label">{label}</div>
      <div className="tms-stat-caption">{caption}</div>
    </div>
  );
}

function TmsModal({ title, onClose, children }: { title: string; onClose: () => void; children?: React.ReactNode }) {
  return (
    <div className="tms-backdrop" onClick={onClose} role="presentation">
      <div className="tms-modal glass-overlay" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="tms-modal-head">
          <h2>{title}</h2>
          <button type="button" className="tms-icon-btn" aria-label="Close" onClick={onClose}><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ConfirmDialog({ title, message, confirmLabel, busyLabel, busy, onConfirm, onClose }: { title: string; message: React.ReactNode; confirmLabel: string; busyLabel: string; busy?: boolean; onConfirm: () => void; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);
  return (
    <div className="tms-backdrop" onClick={() => !busy && onClose()} role="presentation">
      <div className="tms-modal glass-overlay" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="tms-modal-head">
          <h2>{title}</h2>
          <button type="button" className="tms-icon-btn" aria-label="Close" disabled={busy} onClick={onClose}><X size={16} /></button>
        </div>
        <div className="tms-confirm-body">
          <span className="tms-warn"><AlertTriangle size={17} /></span>
          <p>{message}</p>
        </div>
        <div className="tms-modal-foot">
          <button type="button" className="tms-btn" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="tms-btn danger" disabled={busy} onClick={onConfirm}>
            <Trash2 size={13} /> {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function MemberMultiSelect({ roster, excludeIds, picked, onToggle, emptyLabel = 'No one available.' }: { roster: any[]; excludeIds: Set<string>; picked: Set<string>; onToggle: (id: string) => void; emptyLabel?: string }) {
  const [query, setQuery] = useState('');

  const assignable = useMemo(() => {
    const q = query.trim().toLowerCase();
    return roster
      .filter((m: any) => !excludeIds.has(m.id))
      .filter((m: any) => !q
        || m.name.toLowerCase().includes(q)
        || (m.role || '').toLowerCase().includes(q)
        || m.email.toLowerCase().includes(q));
  }, [roster, excludeIds, query]);

  const allPicked = assignable.length > 0 && assignable.every((m: any) => picked.has(m.id));
  const toggleAll = () => {
    if (allPicked) assignable.forEach((m: any) => picked.has(m.id) && onToggle(m.id));
    else assignable.forEach((m: any) => !picked.has(m.id) && onToggle(m.id));
  };

  return (
    <div className="tms-pick">
      <div className="tms-search">
        <Search size={14} aria-hidden />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search people…" aria-label="Search people to add" />
      </div>
      {assignable.length > 0 && (
        <div className="tms-pick-meta">
          <span>{assignable.length} {assignable.length === 1 ? 'person' : 'people'}</span>
          <button type="button" className="tms-link" onClick={toggleAll}>{allPicked ? 'Clear all' : 'Select all'}</button>
        </div>
      )}
      <ul className="tms-pick-list">
        {assignable.length > 0 ? assignable.map((m: any) => {
          const isPicked = picked.has(m.id);
          return (
            <li key={m.id}>
              <button type="button" className={'tms-pick-row' + (isPicked ? ' picked' : '')} onClick={() => onToggle(m.id)}>
                <span className="tms-pick-id">
                  <Avatar name={m.name} avatarUrl={m.avatarUrl || m.avatarDataUrl} />
                  <span className="tms-pick-txt">
                    <span className="tms-strong">{m.name}</span>
                    <span className="tms-dim">{m.email}</span>
                  </span>
                </span>
                <span className={'tms-check' + (isPicked ? ' on' : '')}><Check size={12} strokeWidth={3} /></span>
              </button>
            </li>
          );
        }) : (
          <li className="tms-pick-empty">{query ? 'No one matches that search.' : emptyLabel}</li>
        )}
      </ul>
    </div>
  );
}

function TeamFormModal({ title, submitLabel, initialName = '', withMembers = false, roster, onClose, onSubmit }: { title: string; submitLabel: string; initialName?: string; withMembers?: boolean; roster: any[]; onClose: () => void; onSubmit: (name: string, memberIds: string[]) => Promise<unknown> | void }) {
  const [name, setName] = useState(initialName);
  const [picked, setPicked] = useState(() => new Set<string>());
  const [busy, setBusy] = useState(false);

  const togglePick = (id: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try { await onSubmit(name.trim(), [...picked]); }
    finally { setBusy(false); }
  };

  return (
    <TmsModal title={title} onClose={onClose}>
      <form className="tms-form" onSubmit={submit}>
        <div className="tms-field">
          <label className="tms-label" htmlFor="tms-team-name">Team name</label>
          <input
            id="tms-team-name" className="tms-input" autoFocus value={name}
            onChange={(e) => setName(e.target.value)} placeholder="e.g. Napp Team"
          />
        </div>
        {withMembers && (
          <div className="tms-field">
            <span className="tms-label">Members <span className="tms-label-soft">(optional · {picked.size} selected)</span></span>
            <MemberMultiSelect roster={roster} excludeIds={NO_EXCLUDE} picked={picked} onToggle={togglePick} />
          </div>
        )}
        <div className="tms-modal-foot">
          <button type="button" className="tms-btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="tms-btn primary" disabled={!name.trim() || busy}>
            {busy && <Loader2 size={13} className="tms-spin" />}
            {busy ? 'Saving…' : submitLabel}
          </button>
        </div>
      </form>
    </TmsModal>
  );
}

function AddMembersModal({ team, roster, onClose, onConfirm }: { team: any; roster: any[]; onClose: () => void; onConfirm: (ids: string[]) => Promise<unknown> | void }) {
  const [picked, setPicked] = useState(() => new Set<string>());
  const [busy, setBusy] = useState(false);
  const excludeIds = useMemo(() => new Set<string>(team.memberIds), [team.memberIds]);

  const toggle = (id: string) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const confirm = async () => {
    if (picked.size === 0 || busy) return;
    setBusy(true);
    try { await onConfirm([...picked]); }
    finally { setBusy(false); }
  };

  return (
    <TmsModal title={`Add members to ${team.name}`} onClose={onClose}>
      <MemberMultiSelect
        roster={roster} excludeIds={excludeIds} picked={picked} onToggle={toggle}
        emptyLabel="Everyone is already on this team."
      />
      <div className="tms-modal-foot spread">
        <span className="tms-dim">{picked.size} selected</span>
        <div className="tms-btn-row">
          <button type="button" className="tms-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="tms-btn primary" disabled={picked.size === 0 || busy} onClick={confirm}>
            {busy && <Loader2 size={13} className="tms-spin" />}
            {busy ? 'Adding…' : `Add ${picked.size > 0 ? picked.size : ''}`}
          </button>
        </div>
      </div>
    </TmsModal>
  );
}

// ── Roster admin — add people, import a CSV, edit reporting lines ───────────

// Commas, semicolons, whitespace and newlines all separate — people paste from
// anywhere.
const parseEmails = (raw: string) => [
  ...new Set(raw.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean)),
];

function AddPeopleModal({ teams, onClose, onDone }: { teams?: any[] | null; onClose: () => void; onDone: () => void }) {
  const [raw, setRaw] = useState('');
  const [role, setRole] = useState('member');
  const [teamId, setTeamId] = useState('');
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);

  const emails = parseEmails(raw);

  const submit = async () => {
    if (!emails.length || busy) return;
    setBusy(true); setError(null);
    try {
      if (notify) {
        setResult(await op({ op: 'org-invite', emails, role, ...(teamId ? { teamId } : {}) }));
      } else {
        // No batch on the roster-only path — shape it like the emailed one so
        // the summary reads the same either way.
        const invited: any[] = []; const skipped: any[] = [];
        for (const email of emails) {
          try {
            const u = await op({ op: 'user-invite', email });
            invited.push({ email: (u && u.email) || email });
          } catch (e) { skipped.push({ email, reason: e.message }); }
        }
        setResult({ invited, skipped, failed: [] });
      }
      onDone();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  if (result) {
    return (
      <TmsModal title="Add members" onClose={onClose}>
        <InviteSummary result={result} onDone={onClose} />
      </TmsModal>
    );
  }
  return (
    <TmsModal title="Add members" onClose={onClose}>
      <div className="tms-form">
        <p className="tms-note">
          One address per line, or separated by commas. They join the organization;
          teams are assigned separately.
        </p>
        <div className="tms-field">
          <label className="tms-label" htmlFor="tms-emails">Email addresses</label>
          <textarea
            id="tms-emails" className="tms-input tms-area" rows={4} autoFocus value={raw}
            onChange={(e) => setRaw(e.target.value)}
            placeholder="someone@company.com, someone.else@company.com"
          />
        </div>
        <div className="tms-row2">
          <div className="tms-field">
            <label className="tms-label" htmlFor="tms-role">Role</label>
            <select id="tms-role" className="tms-input" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </div>
          <div className="tms-field">
            <label className="tms-label" htmlFor="tms-team">
              Team <span className="tms-label-soft">(optional)</span>
            </label>
            <select id="tms-team" className="tms-input" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
              <option value="">No team</option>
              {(teams || []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
        </div>
        <label className="tms-opt">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          <span>
            Email them an invitation link
            {!notify && <em> — nothing is sent; they are added to the roster only</em>}
          </span>
        </label>
        {error && <p className="tms-err"><AlertTriangle size={13} /> {error}</p>}
        <div className="tms-modal-foot">
          <button type="button" className="tms-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="tms-btn primary" disabled={!emails.length || busy} onClick={submit}>
            {busy ? <Loader2 size={13} className="tms-spin" /> : <UserPlus size={13} />}
            {busy ? 'Adding…' : emails.length > 1 ? `Add ${emails.length} people` : 'Add member'}
          </button>
        </div>
      </div>
    </TmsModal>
  );
}

function SummaryTiles({ cells }: { cells: any[] }) {
  return (
    <div className="tms-sum">
      {cells.map((c) => (
        <div key={c.label} className={'tms-sum-cell' + (c.danger && c.value > 0 ? ' danger' : '')}>
          <b>{c.value}</b><span>{c.label}</span>
        </div>
      ))}
    </div>
  );
}

function SummaryList({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="tms-sum-list">
      <p className="tms-label">{title}</p>
      <ul>{children}</ul>
    </div>
  );
}

function InviteSummary({ result, onDone }: { result: any; onDone: () => void }) {
  const invited = result.invited || [];
  const skipped = result.skipped || [];
  const failed = result.failed || [];
  return (
    <div className="tms-form">
      <SummaryTiles cells={[
        { label: 'Added', value: invited.length },
        { label: 'Skipped', value: skipped.length },
        { label: 'Failed', value: failed.length, danger: true },
      ]} />
      {skipped.length > 0 && (
        <SummaryList title="Skipped">
          {skipped.map((s: any) => <li key={s.email}>{s.email} — {s.reason}</li>)}
        </SummaryList>
      )}
      {failed.length > 0 && (
        <SummaryList title="Failed">
          {failed.map((f: any) => <li key={f.email}>{f.email} — {f.reason}</li>)}
        </SummaryList>
      )}
      <div className="tms-modal-foot">
        <button type="button" className="tms-btn primary" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

function ImportRosterModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const downloadTemplate = async () => {
    setError(null); setNote(null); setSaving(true);
    try {
      const res = await op({ op: 'roster-template' });
      const saved = await window.tokenAPI.saveRosterTemplate(res && res.csv);
      if (saved && saved.error) setError(saved.error);
      else if (saved && saved.ok) setNote('Template saved.');
    } catch (e) { setError(e.message); }
    finally { setSaving(false); }
  };

  const submit = async () => {
    if (!file || busy) return;
    setBusy(true); setError(null);
    try {
      const csv = await file.text();
      setResult(await op({ op: 'roster-import', csv }));
      onDone();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  if (result) {
    return (
      <TmsModal title="Import roster" onClose={onClose}>
        <ImportSummary result={result} onDone={onClose} />
      </TmsModal>
    );
  }
  return (
    <TmsModal title="Import roster" onClose={onClose}>
      <div className="tms-form">
        <p className="tms-note">
          Add people in bulk. Download the template, fill in one person per row —
          email and name, with optional role and manager columns — then upload it.
          Everyone joins the org; teams are assigned separately.
        </p>
        <button type="button" className="tms-btn wide" disabled={saving} onClick={downloadTemplate}>
          {saving ? <Loader2 size={13} className="tms-spin" /> : <Download size={13} />}
          Download CSV template
        </button>
        <input
          ref={inputRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }}
          onChange={(e) => { setError(null); setFile((e.target.files && e.target.files[0]) || null); }}
        />
        <button type="button" className="tms-drop" onClick={() => inputRef.current && inputRef.current.click()}>
          <FileUp size={16} />
          <span>
            <b>{file ? file.name : 'Choose a CSV file…'}</b>
            <em>{file ? `${(file.size / 1024).toFixed(1)} KB` : 'Exported from Excel or Sheets'}</em>
          </span>
        </button>
        {note && <p className="tms-note">{note}</p>}
        {error && <p className="tms-err"><AlertTriangle size={13} /> {error}</p>}
        <div className="tms-modal-foot">
          <button type="button" className="tms-btn" onClick={onClose}>Cancel</button>
          <button type="button" className="tms-btn primary" disabled={!file || busy} onClick={submit}>
            {busy && <Loader2 size={13} className="tms-spin" />}
            {busy ? 'Importing…' : 'Import'}
          </button>
        </div>
      </div>
    </TmsModal>
  );
}

function ImportSummary({ result, onDone }: { result: any; onDone: () => void }) {
  const created = result.created || [];
  const skipped = result.skipped || [];
  const errors = result.errors || [];
  return (
    <div className="tms-form">
      <SummaryTiles cells={[
        { label: 'Added', value: created.length },
        { label: 'Skipped', value: skipped.length },
        { label: 'Errors', value: errors.length, danger: true },
      ]} />
      {skipped.length > 0 && (
        <SummaryList title="Skipped — already in the organization">
          {skipped.map((s: any) => <li key={s.email}>{s.email} — {s.reason}</li>)}
        </SummaryList>
      )}
      {errors.length > 0 && (
        <SummaryList title="Errors">
          {errors.map((e: any, i: number) => (
            <li key={`${e.row}-${i}`}>Row {e.row}{e.email ? ` (${e.email})` : ''} — {e.reason}</li>
          ))}
        </SummaryList>
      )}
      <div className="tms-modal-foot">
        <button type="button" className="tms-btn primary" onClick={onDone}>Done</button>
      </div>
    </div>
  );
}

function ReportingLines({ members, canEdit, onChanged }: { members: any[]; canEdit?: boolean; onChanged: () => void }) {
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const nameOf = useMemo(() => new Map<string, string>(members.map((m: any) => [m.id, m.name])), [members]);
  const sorted = useMemo(
    () => [...members].sort((a, b) => a.name.localeCompare(b.name)),
    [members],
  );
  const groups = useMemo(() => {
    const by = new Map<string, any[]>();
    for (const m of members) {
      if (!m.managerId) continue;
      by.set(m.managerId, [...(by.get(m.managerId) || []), m]);
    }
    return [...by.entries()]
      .map(([managerId, reports]) => ({
        managerId,
        // A manager removed from the org leaves their reports pointing at a name
        // we no longer have; saying so beats an empty header.
        managerName: nameOf.get(managerId) || 'Someone no longer in the org',
        reports: [...reports].sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.managerName.localeCompare(b.managerName));
  }, [members, nameOf]);

  const unassigned = useMemo(
    () => sorted.filter((m) => !m.managerId),
    [sorted],
  );

  const setManager = async (personId: string, managerId?: string | null) => {
    setSavingId(personId); setError(null);
    try {
      const r = await window.tokenAPI.syncSetManager(personId, managerId || null);
      if (!r || r.ok === false) throw new Error((r && r.error) || 'That reporting line was refused.');
      onChanged();
    } catch (e) { setError(e.message); }
    finally { setSavingId(null); }
  };

  const line = (m: any) => (
    <li key={m.id} className="rl-row">
      <span className="rl-who"><Avatar name={m.name} avatarUrl={m.avatarUrl || m.avatarDataUrl} size={28} />{m.name}</span>
      {canEdit ? (
        <span className="rl-pick">
          <span className="tms-label-soft">Reports to</span>
          <select
            className="tms-input" aria-label={`Reports to, for ${m.name}`}
            value={m.managerId || ''} disabled={savingId === m.id}
            onChange={(e) => setManager(m.id, e.target.value)}
          >
            <option value="">No manager</option>
            {sorted.filter((c: any) => c.id !== m.id)
              .map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </span>
      ) : (
        <span className="tms-label-soft">
          {m.managerId ? `Reports to ${nameOf.get(m.managerId) || 'someone no longer here'}` : 'No manager'}
        </span>
      )}
    </li>
  );

  return (
    <section className="rl glass">
      <p className="tms-strong">Reporting lines</p>
      <p className="tms-note">
        {canEdit
          ? 'Who reports to whom. Change a line here, or clear it to move someone back to unassigned.'
          : 'Who reports to whom. Only an admin can change these.'}
      </p>
      {error && <p className="tms-err"><AlertTriangle size={13} /> {error}</p>}
      {groups.map((g) => (
        <div key={g.managerId} className="rl-group">
          <p className="rl-mgr">{g.managerName}</p>
          <ul>{g.reports.map(line)}</ul>
        </div>
      ))}
      {unassigned.length > 0 && (
        <div className="rl-group">
          <p className="rl-mgr">No manager yet · {unassigned.length}</p>
          <ul>{unassigned.map(line)}</ul>
        </div>
      )}
      {groups.length === 0 && unassigned.length === 0 && (
        <p className="tms-note">Nobody on the roster yet.</p>
      )}
    </section>
  );
}

function TeamDetail({
  team, allTeams, byId, canManage, isAdmin,
  onSelectTeam, onSelectMember, onRename, onDelete, onAddMembers, onRemoveMember, onSetRole,
}: {
  team: any;
  allTeams: any[];
  byId: Map<string, any>;
  canManage?: boolean;
  isAdmin?: boolean;
  onSelectTeam: (id: string) => void;
  onSelectMember: (id: string) => void;
  onRename: () => void;
  onDelete: () => void;
  onAddMembers: () => void;
  onRemoveMember: (m: any) => void;
  onSetRole: (userId: string, role: string) => void;
}) {
  const [memberQuery, setMemberQuery] = useState('');

  const roleOf = (userId: string) =>
    (team.members || []).find((mm: any) => mm.userId === userId)?.role ?? 'member';
  const members = team.memberIds.map((id: string) => byId.get(id)).filter(Boolean);
  const color = teamColor(team);
  const q = memberQuery.trim().toLowerCase();
  const filtered = q
    ? members.filter((m: any) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
    : members;
  // Managers first, then A–Z — same order the web renders.
  const visible = [...filtered].sort(
    (a: any, b: any) => (roleOf(b.id) === 'manager' ? 1 : 0) - (roleOf(a.id) === 'manager' ? 1 : 0) || a.name.localeCompare(b.name),
  );

  return (
    <div className="tms-detail">
      <div className="tms-detail-head">
        <div className="tms-detail-id">
          <span className="tms-mono big" style={{ backgroundColor: `${color}1f`, borderColor: `${color}33`, color }}>
            {teamInitials(team.name)}
          </span>
          <h2>{team.name}</h2>
        </div>
        <div className="tms-detail-actions">
          {canManage && (
            <button type="button" className="tms-btn xs" onClick={onRename}><Pencil size={12} /> Rename</button>
          )}
          {isAdmin && (
            <button type="button" className="tms-btn xs danger" onClick={onDelete}><Trash2 size={12} /> Delete</button>
          )}
        </div>
      </div>

      <div className="tms-members-bar">
        <h3>Members · {members.length}</h3>
        <div className="tms-members-tools">
          {members.length > 6 && (
            <div className="tms-search sm">
              <Search size={13} aria-hidden />
              <input value={memberQuery} onChange={(e) => setMemberQuery(e.target.value)} placeholder="Search members…" />
            </div>
          )}
          {canManage && (
            <button type="button" className="tms-btn xs" onClick={onAddMembers}><UserPlus size={12} /> Add members</button>
          )}
        </div>
      </div>

      {members.length === 0 ? (
        <div className="tms-mempty">
          <p>No members on this team yet.</p>
          <p>Use “Add members” to staff it.</p>
        </div>
      ) : visible.length === 0 ? (
        <div className="tms-mempty">
          <p>No members match “{memberQuery}”.</p>
        </div>
      ) : (
        <ul className="tms-mlist">
          {visible.map((m: any) => {
            const otherTeams = allTeams.filter((t: any) => t.id !== team.id && t.memberIds.includes(m.id));
            const mgr = roleOf(m.id) === 'manager';
            return (
              <li key={m.id} className="tms-mrow">
                <div
                  className="tms-mid" role="button" tabIndex={0}
                  onClick={() => onSelectMember(m.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectMember(m.id); }
                  }}
                >
                  <Avatar name={m.name} avatarUrl={m.avatarUrl || m.avatarDataUrl} />
                  <div className="tms-mtxt">
                    <span className="tms-strong">{m.name}</span>
                    <span className="tms-dim">{m.email}</span>
                    {otherTeams.length > 0 && (
                      <span className="tms-also">
                        <span className="tms-faint">also on</span>
                        {otherTeams.map((t: any) => {
                          const c = teamColor(t);
                          return (
                            <button
                              key={t.id} type="button" className="tms-teamchip" title={`Go to ${t.name}`}
                              style={{ backgroundColor: `${c}1f`, borderColor: `${c}33`, color: c }}
                              onClick={(e) => { e.stopPropagation(); onSelectTeam(t.id); }}
                            >{t.name}</button>
                          );
                        })}
                      </span>
                    )}
                  </div>
                </div>
                <div className="tms-mctl">
                  {canManage ? (
                    <select
                      className={'tms-role' + (mgr ? ' mgr' : '')}
                      value={roleOf(m.id)}
                      aria-label={`Role for ${m.name} on ${team.name}`}
                      onChange={(e) => onSetRole(m.id, e.target.value)}
                    >
                      <option value="manager">Manager</option>
                      <option value="member">Member</option>
                    </select>
                  ) : (
                    <span className={'tms-role-pill' + (mgr ? ' mgr' : '')}>{mgr ? 'Manager' : 'Member'}</span>
                  )}
                  {canManage && (
                    <button
                      type="button" className="tms-icon-btn danger"
                      aria-label={`Remove ${m.name} from ${team.name}`}
                      title={`Remove ${m.name} from ${team.name}`}
                      onClick={() => onRemoveMember(m)}
                    ><Trash2 size={14} /></button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function TeamsPane({ myId, isAdmin, goto, roster, teamsState, onChanged }: { myId?: string; isAdmin?: boolean; goto?: (mode: string, arg?: any, tab?: string) => void; roster: any; teamsState: any; onChanged: () => void }) {
  const teams = teamsState.teams;
  const members = roster.members || [];
  // A failed roster load must not masquerade as empty teams.
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (roster.error) setError(roster.error); }, [roster.error]);
  const [toast, setToast] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [teamQuery, setTeamQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const list = useMemo(() => teams || [], [teams]);
  const byId = useMemo(() => new Map<string, any>(members.map((m: any) => [m.id, m])), [members]);
  const selected = list.find((t: any) => t.id === selectedId) ?? null;

  useEffect(() => {
    if (!selected && list.length > 0) setSelectedId(list[0].id);
  }, [selected, list]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const assignedIds = useMemo(() => new Set(list.flatMap((t: any) => t.memberIds)), [list]);
  const pendingInvites = [...assignedIds].filter((id) => byId.get(id)?.status === 'invited').length;
  const sizeSpark = list.map((t: any) => t.memberIds.length);
  const inviteSpark = list.map((t: any) => t.memberIds.filter((id: string) => byId.get(id)?.status === 'invited').length);
  const spark = (a: number[]) => (a.length ? a : [0]);

  const visibleTeams = useMemo(() => {
    const q = teamQuery.trim().toLowerCase();
    return q ? list.filter((t: any) => t.name.toLowerCase().includes(q)) : list;
  }, [list, teamQuery]);

  const handleCreate = async (name: string, memberIds: string[]) => {
    setError(null);
    let created: any;
    try { created = await op({ op: 'team-create', name }); }
    catch (e) { setError(e.message); return; }
    let assignFailed = null;
    if (created?.id && memberIds.length > 0) {
      try { await op({ op: 'team-assign', teamId: created.id, userIds: memberIds }); }
      catch (e) { assignFailed = e.message; setError(e.message); }
    }
    if (created?.id) setSelectedId(created.id);
    setShowCreate(false);
    setToast(assignFailed ? `${name} created — adding members failed` : `${name} created`);
    onChanged();
  };

  const handleRename = async (name: string) => {
    setError(null);
    try {
      await op({ op: 'team-rename', teamId: selected.id, name });
      setShowRename(false);
      setToast('Team updated');
      onChanged();
    } catch (e) { setError(e.message); }
  };

  const handleDelete = async () => {
    const { id, name } = selected;
    setBusy(true); setError(null);
    try {
      await op({ op: 'team-delete', teamId: id });
      const remaining = list.filter((t: any) => t.id !== id);
      setSelectedId(remaining[0]?.id ?? null);
      setToast(`${name} deleted`);
      setShowDelete(false);
      onChanged();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  const handleAdd = async (memberIds: string[]) => {
    setError(null);
    try {
      await op({ op: 'team-assign', teamId: selected.id, userIds: memberIds });
      setShowAddMembers(false);
      setToast(`${memberIds.length} ${memberIds.length === 1 ? 'person' : 'people'} added`);
      onChanged();
    } catch (e) { setError(e.message); }
  };

  const handleRemove = async () => {
    setBusy(true); setError(null);
    try {
      await op({ op: 'team-unassign', teamId: selected.id, userId: pendingRemoval.id });
      setToast(`${pendingRemoval.name} removed from ${selected.name}`);
      setPendingRemoval(null);
      onChanged();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  const handleSetRole = async (userId: string, role: string) => {
    setError(null);
    try { await op({ op: 'team-role', teamId: selected.id, userId, role }); onChanged(); }
    catch (e) { setError(e.message); }
  };

  const canManage = selected ? (isAdmin || selected.myRole === 'manager' || selected.myRole === 'admin') : false;

  return (
    <div className="single-col">
      <WinHeader
        eyebrow="Teams"
        title="Build your teams."
        subtitle="Create teams and assign people — a member can sit on more than one."
        live={false}
        actions={isAdmin && (
          <>
            <button type="button" className="tms-btn" onClick={() => setShowImport(true)}>
              <Upload size={14} /> Import roster
            </button>
            <button type="button" className="tms-btn" onClick={() => setShowInvite(true)}>
              <UserPlus size={14} /> Add members
            </button>
            <button type="button" className="tms-btn primary" onClick={() => setShowCreate(true)}>
              <Plus size={14} /> Create team
            </button>
          </>
        )}
      />
      <main className="content">
        {error && (
          <div className="tms-banner" role="alert">
            <span><AlertTriangle size={14} /> {error}</span>
            <button type="button" className="tms-icon-btn" aria-label="Dismiss error" onClick={() => setError(null)}><X size={14} /></button>
          </div>
        )}

        <div className="tms-stats">
          <StatCard icon={Users} label="Teams" value={list.length} caption="across your org" spark={spark(sizeSpark)} />
          <StatCard icon={UserCheck} label="People assigned" value={assignedIds.size} caption="unique members staffed" spark={spark(sizeSpark)} />
          <StatCard
            icon={Mail} amber label="Yet to sign in" value={pendingInvites}
            caption={pendingInvites > 0 ? 'assigned, not signed in yet' : 'everyone has signed in'}
            spark={spark(inviteSpark)}
          />
        </div>

        <ClimbPanel goto={goto} myId={myId} />
        {teams === null ? (
          <div className="empty">Loading teams…</div>
        ) : list.length === 0 ? (
          <div className="tms-firstrun">
            <Users size={30} />
            <p className="tms-strong">No teams yet.</p>
            <p className="tms-dim">Create your first team to start assigning people.</p>
            {isAdmin && (
              <button type="button" className="tms-btn primary" onClick={() => setShowCreate(true)}>
                <Plus size={14} /> Create team
              </button>
            )}
          </div>
        ) : (

          <div className="tms-md">
            <div className="tms-list">
              <div className="tms-search">
                <Search size={14} aria-hidden />
                <input value={teamQuery} onChange={(e) => setTeamQuery(e.target.value)} placeholder="Search teams…" aria-label="Search teams" />
              </div>
              {visibleTeams.length > 0 ? visibleTeams.map((team: any) => {
                const isActive = team.id === selectedId;
                const color = teamColor(team);
                const tMembers = team.memberIds.map((id: string) => byId.get(id)).filter(Boolean);
                return (
                  <button key={team.id} type="button" className={'tms-row' + (isActive ? ' active' : '')} onClick={() => setSelectedId(team.id)}>
                    <span className="tms-mono" style={{ backgroundColor: `${color}1f`, borderColor: `${color}33`, color }}>
                      {teamInitials(team.name)}
                    </span>
                    <span className="tms-row-txt">
                      <span className={'tms-row-name' + (isActive ? ' active' : '')}>{team.name}</span>
                      <span className="tms-faint">{team.memberIds.length} {team.memberIds.length === 1 ? 'member' : 'members'}</span>
                    </span>
                    <AvatarStack members={tMembers} max={2} />
                  </button>
                );
              }) : (
                <div className="tms-nomatch">No teams match “{teamQuery}”.</div>
              )}
            </div>

            <div className="tms-detail-col">
              {selected ? (
                <TeamDetail
                  key={selected.id}
                  team={selected}
                  allTeams={list}
                  byId={byId}
                  canManage={canManage}
                  isAdmin={isAdmin}
                  onSelectTeam={setSelectedId}
                  onSelectMember={(id) => goto && goto('dashboard', id, 'teams2')}
                  onRename={() => setShowRename(true)}
                  onDelete={() => setShowDelete(true)}
                  onAddMembers={() => setShowAddMembers(true)}
                  onRemoveMember={setPendingRemoval}
                  onSetRole={handleSetRole}
                />
              ) : (
                <div className="tms-placeholder">
                  <Users size={28} />
                  <p className="tms-strong">Select a team to manage it.</p>
                  <p className="tms-dim">Or create a new one from the top right.</p>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {showCreate && (
        <TeamFormModal
          title="Create team" submitLabel="Create team" withMembers roster={members}
          onClose={() => setShowCreate(false)} onSubmit={handleCreate}
        />
      )}
      {showRename && selected && (
        <TeamFormModal
          title="Rename team" submitLabel="Save changes" initialName={selected.name} roster={members}
          onClose={() => setShowRename(false)} onSubmit={handleRename}
        />
      )}
      {showAddMembers && selected && (
        <AddMembersModal team={selected} roster={members} onClose={() => setShowAddMembers(false)} onConfirm={handleAdd} />
      )}
      {showImport && (
        <ImportRosterModal
          onClose={() => setShowImport(false)}
          onDone={() => { setToast('Roster imported'); onChanged(); }}
        />
      )}
      {showInvite && (
        <AddPeopleModal
          teams={list}
          onClose={() => setShowInvite(false)}
          onDone={() => { setToast('Members added'); onChanged(); }}
        />
      )}
      {showDelete && selected && (
        <ConfirmDialog
          title="Delete team"
          message={<>
            Delete <strong>{selected.name}</strong>?{' '}
            {selected.memberIds.length > 0
              ? `${selected.memberIds.length} ${selected.memberIds.length === 1 ? 'member' : 'members'} will be unassigned from this team.`
              : 'This team has no members.'}{' '}
            This can’t be undone.
          </>}
          confirmLabel="Delete team" busyLabel="Deleting…" busy={busy}
          onClose={() => setShowDelete(false)} onConfirm={handleDelete}
        />
      )}
      {pendingRemoval && selected && (
        <ConfirmDialog
          title="Remove member"
          message={<>
            Remove <strong>{pendingRemoval.name}</strong> from <strong>{selected.name}</strong>?
            {' '}They stay on the roster and on any other teams.
          </>}
          confirmLabel="Remove member" busyLabel="Removing…" busy={busy}
          onClose={() => setPendingRemoval(null)} onConfirm={handleRemove}
        />
      )}
      {toast && <div className="tms-toast">{toast}</div>}
    </div>
  );
}

export default function People({ goto, isAdmin, myId, mode = 'roles' }: { goto?: (mode: string, arg?: any, tab?: string) => void; isAdmin?: boolean; myId?: string; mode?: string }) {
  const roster = useRoster();
  const teamsState = useTeams();
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const onChanged = useCallback(() => { roster.reload(); teamsState.reload(); }, [roster, teamsState]);

  if (mode === 'teams') {
    return (
      <TeamsPane
        myId={myId} isAdmin={isAdmin} goto={goto} roster={roster}
        teamsState={teamsState} onChanged={onChanged}
      />
    );
  }
  return (
    <div className="single-col">
      <WinHeader
        title="Roles"
        subtitle="Org roles across the roster — same permissions as the web"
        actions={isAdmin && (
          <>
            <button type="button" className="tms-btn xs" onClick={() => setShowImport(true)}>
              <Upload size={12} /> Import members
            </button>
            <button type="button" className="tms-btn xs primary" onClick={() => setShowAdd(true)}>
              <UserPlus size={12} /> Add members
            </button>
          </>
        )}
      />
      <main className="content">
        <PeopleTab isAdmin={isAdmin} myId={myId} goto={goto} roster={roster} teams={teamsState.teams} onChanged={onChanged} />
        {roster.members && (
          <ReportingLines members={roster.members} canEdit={isAdmin} onChanged={onChanged} />
        )}
      </main>
      {showAdd && (
        <AddPeopleModal
          teams={teamsState.teams}
          onClose={() => setShowAdd(false)}
          onDone={onChanged}
        />
      )}
      {showImport && (
        <ImportRosterModal onClose={() => setShowImport(false)} onDone={onChanged} />
      )}
    </div>
  );
}
