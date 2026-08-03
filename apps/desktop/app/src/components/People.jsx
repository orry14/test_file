import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, Check, Loader2, Mail, Pencil, Plus, Search, Trash2,
  UserCheck, UserPlus, Users, X,
} from 'lucide-react';
import { WinHeader } from './WinChrome.jsx';
import ClimbPanel from './ClimbPanel.jsx';

// The web's Roles + Teams pages on the desktop, over the device door. Writes
// call the same server methods the web does; the enrolled role authorizes.

const ROLE_ORDER = { owner: 0, admin: 1, manager: 2, member: 3 };

function useRoster() {
  const [members, setMembers] = useState(null);
  const [error, setError] = useState(null);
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
  const [teams, setTeams] = useState(null);
  const load = useCallback(() => {
    window.tokenAPI.syncMyTeams()
      .then((r) => setTeams(r.teams || []))
      .catch(() => setTeams([]));
  }, []);
  useEffect(() => { load(); }, [load]);
  return { teams, reload: load };
}

async function op(body) {
  const r = await window.tokenAPI.syncAdminOp(body);
  if (!r || !r.ok) throw new Error((r && r.error) || 'The server refused that change.');
  return r.data;
}

function PeopleTab({ isAdmin, myId, goto, roster, teams, onChanged }) {
  const { members, error } = roster;
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [note, setNote] = useState(null);

  const act = async (id, body) => {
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
          {shown.map((m) => {
            const self = m.id === myId;
            const editable = isAdmin && !self && m.role !== 'owner';
            return (
              <tr key={m.id}>
                <td className="ppl-name" onClick={() => goto && goto('dashboard', m.id)}>{m.name}</td>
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
                    {editable && (
                      <button
                        type="button"
                        className="ppl-x"
                        title="Remove from roster (they can sign back in later)"
                        disabled={busyId === m.id}
                        onClick={() => act(m.id, { op: 'user-remove', userId: m.id })}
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
    </>
  );
}

// ── Teams pane — the web's admin Teams page, one section at a time ──────────

const TEAM_COLORS = ['#adadad', '#8a8a8a', '#676767', '#4f4f4f', '#c9c9c9'];
const NO_EXCLUDE = new Set();

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function teamColor(team) {
  return TEAM_COLORS[hashStr(team.id) % TEAM_COLORS.length];
}

function teamInitials(name) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length >= 2 ? words[0][0] + words[1][0] : name.slice(0, 2);
  return letters.toUpperCase();
}

function personInitials(name) {
  return (name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
}

function Avatar({ name, size = 36 }) {
  return (
    <span
      className="tms-avatar"
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.32)) }}
    >{personInitials(name)}</span>
  );
}

function AvatarStack({ members, max = 2 }) {
  if (members.length === 0) return null;
  const shown = members.slice(0, max);
  const extra = members.length - shown.length;
  return (
    <span className="tms-stack">
      {shown.map((m) => <Avatar key={m.id} name={m.name} size={22} />)}
      {extra > 0 && <span className="tms-stack-extra">+{extra}</span>}
    </span>
  );
}

function Sparkline({ values }) {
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

function StatCard({ icon: Icon, label, value, caption, amber, spark }) {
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

function TmsModal({ title, onClose, children }) {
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

function ConfirmDialog({ title, message, confirmLabel, busyLabel, busy, onConfirm, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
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

function MemberMultiSelect({ roster, excludeIds, picked, onToggle, emptyLabel = 'No one available.' }) {
  const [query, setQuery] = useState('');

  const assignable = useMemo(() => {
    const q = query.trim().toLowerCase();
    return roster
      .filter((m) => !excludeIds.has(m.id))
      .filter((m) => !q
        || m.name.toLowerCase().includes(q)
        || (m.role || '').toLowerCase().includes(q)
        || m.email.toLowerCase().includes(q));
  }, [roster, excludeIds, query]);

  const allPicked = assignable.length > 0 && assignable.every((m) => picked.has(m.id));
  const toggleAll = () => {
    if (allPicked) assignable.forEach((m) => picked.has(m.id) && onToggle(m.id));
    else assignable.forEach((m) => !picked.has(m.id) && onToggle(m.id));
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
        {assignable.length > 0 ? assignable.map((m) => {
          const isPicked = picked.has(m.id);
          return (
            <li key={m.id}>
              <button type="button" className={'tms-pick-row' + (isPicked ? ' picked' : '')} onClick={() => onToggle(m.id)}>
                <span className="tms-pick-id">
                  <Avatar name={m.name} />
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

function TeamFormModal({ title, submitLabel, initialName = '', withMembers = false, roster, onClose, onSubmit }) {
  const [name, setName] = useState(initialName);
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);

  const togglePick = (id) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const submit = async (e) => {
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

function AddMembersModal({ team, roster, onClose, onConfirm }) {
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const excludeIds = useMemo(() => new Set(team.memberIds), [team.memberIds]);

  const toggle = (id) => setPicked((prev) => {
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

function TeamDetail({
  team, allTeams, byId, canManage, isAdmin,
  onSelectTeam, onSelectMember, onRename, onDelete, onAddMembers, onRemoveMember, onSetRole,
}) {
  const [memberQuery, setMemberQuery] = useState('');

  const roleOf = (userId) =>
    (team.members || []).find((mm) => mm.userId === userId)?.role ?? 'member';
  const members = team.memberIds.map((id) => byId.get(id)).filter(Boolean);
  const color = teamColor(team);
  const q = memberQuery.trim().toLowerCase();
  const filtered = q
    ? members.filter((m) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q))
    : members;
  // Managers first, then A–Z — same order the web renders.
  const visible = [...filtered].sort(
    (a, b) => (roleOf(b.id) === 'manager' ? 1 : 0) - (roleOf(a.id) === 'manager' ? 1 : 0) || a.name.localeCompare(b.name),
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
          {visible.map((m) => {
            const otherTeams = allTeams.filter((t) => t.id !== team.id && t.memberIds.includes(m.id));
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
                  <Avatar name={m.name} />
                  <div className="tms-mtxt">
                    <span className="tms-strong">{m.name}</span>
                    <span className="tms-dim">{m.email}</span>
                    {otherTeams.length > 0 && (
                      <span className="tms-also">
                        <span className="tms-faint">also on</span>
                        {otherTeams.map((t) => {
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

function TeamsPane({ myId, isAdmin, goto, roster, teamsState, onChanged }) {
  const teams = teamsState.teams;
  const members = roster.members || [];
  // A failed roster load must not masquerade as empty teams.
  const [error, setError] = useState(null);
  useEffect(() => { if (roster.error) setError(roster.error); }, [roster.error]);
  const [toast, setToast] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [teamQuery, setTeamQuery] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [showDelete, setShowDelete] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState(null);
  const [busy, setBusy] = useState(false);

  const list = useMemo(() => teams || [], [teams]);
  const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const selected = list.find((t) => t.id === selectedId) ?? null;

  useEffect(() => {
    if (!selected && list.length > 0) setSelectedId(list[0].id);
  }, [selected, list]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const assignedIds = useMemo(() => new Set(list.flatMap((t) => t.memberIds)), [list]);
  const pendingInvites = [...assignedIds].filter((id) => byId.get(id)?.status === 'invited').length;
  const sizeSpark = list.map((t) => t.memberIds.length);
  const inviteSpark = list.map((t) => t.memberIds.filter((id) => byId.get(id)?.status === 'invited').length);
  const spark = (a) => (a.length ? a : [0]);

  const visibleTeams = useMemo(() => {
    const q = teamQuery.trim().toLowerCase();
    return q ? list.filter((t) => t.name.toLowerCase().includes(q)) : list;
  }, [list, teamQuery]);

  const handleCreate = async (name, memberIds) => {
    setError(null);
    let created;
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

  const handleRename = async (name) => {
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
      const remaining = list.filter((t) => t.id !== id);
      setSelectedId(remaining[0]?.id ?? null);
      setToast(`${name} deleted`);
      setShowDelete(false);
      onChanged();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };

  const handleAdd = async (memberIds) => {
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

  const handleSetRole = async (userId, role) => {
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
          <button type="button" className="tms-btn primary" onClick={() => setShowCreate(true)}>
            <Plus size={14} /> Create team
          </button>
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
              {visibleTeams.length > 0 ? visibleTeams.map((team) => {
                const isActive = team.id === selectedId;
                const color = teamColor(team);
                const tMembers = team.memberIds.map((id) => byId.get(id)).filter(Boolean);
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
                  onSelectMember={(id) => goto && goto('dashboard', id)}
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

export default function People({ goto, isAdmin, myId, mode = 'roles' }) {
  const roster = useRoster();
  const teamsState = useTeams();
  const onChanged = () => { roster.reload(); teamsState.reload(); };

  if (mode === 'teams') {
    return <TeamsPane myId={myId} isAdmin={isAdmin} goto={goto} roster={roster} teamsState={teamsState} onChanged={onChanged} />;
  }
  return (
    <div className="single-col">
      <WinHeader
        title="Roles"
        subtitle="Org roles across the roster — same permissions as the web"
      />
      <main className="content">
        <PeopleTab isAdmin={isAdmin} myId={myId} goto={goto} roster={roster} teams={teamsState.teams} onChanged={onChanged} />
      </main>
    </div>
  );
}
