import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Search, Trash2, X } from 'lucide-react';
import { WinHeader } from './WinChrome.jsx';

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

function TeamsTab({ isAdmin, roster, teamsState, onChanged }) {
  const { teams } = teamsState;
  const members = roster.members || [];
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [adding, setAdding] = useState(null);
  const [renaming, setRenaming] = useState(null);

  const act = async (body) => {
    setBusy(true); setNote(null);
    try { await op(body); onChanged(); }
    catch (e) { setNote(e.message); }
    finally { setBusy(false); }
  };

  if (teams === null) return <div className="empty">Loading teams…</div>;
  const byId = new Map(members.map((m) => [m.id, m]));
  const assigned = new Set(teams.flatMap((t) => t.memberIds));
  return (
    <>
      {note && <p className="ppl-note">{note}</p>}
      <p className="ppl-strip">
        {teams.length} team{teams.length === 1 ? '' : 's'} · {assigned.size} of {members.length} people assigned
      </p>
      {isAdmin && (
        <form
          className="ppl-newteam"
          onSubmit={(e) => { e.preventDefault(); if (newName.trim()) { act({ op: 'team-create', name: newName.trim() }); setNewName(''); } }}
        >
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New team name" />
          <button type="submit" disabled={busy || !newName.trim()}><Plus size={13} /> Create</button>
        </form>
      )}
      {teams.length === 0 && <div className="empty">No teams yet.</div>}
      {teams.map((t) => {
        const canEdit = isAdmin || t.myRole === 'manager';
        const rows = t.members || t.memberIds.map((id) => ({ userId: id, role: 'member' }));
        return (
          <div key={t.id} className="ppl-team">
            <div className="ppl-team-head">
              {renaming && renaming.teamId === t.id ? (
                <form onSubmit={(e) => { e.preventDefault(); if (renaming.name.trim()) act({ op: 'team-rename', teamId: t.id, name: renaming.name.trim() }); setRenaming(null); }}>
                  <input className="ppl-rename" autoFocus value={renaming.name}
                    onChange={(e) => setRenaming({ teamId: t.id, name: e.target.value })}
                    onBlur={() => setRenaming(null)} />
                </form>
              ) : (
                <span className="ppl-name" title={canEdit ? 'Click to rename' : undefined}
                  onClick={() => canEdit && setRenaming({ teamId: t.id, name: t.name })}>{t.name}</span>
              )}
              <span className="ppl-dim">{rows.length} member{rows.length === 1 ? '' : 's'}</span>
              {isAdmin && (
                <button type="button" className="ppl-x" title="Delete team" disabled={busy}
                  onClick={() => act({ op: 'team-delete', teamId: t.id })}><Trash2 size={13} /></button>
              )}
            </div>
            <table className="ppl-table">
              <tbody>
                {rows.map(({ userId: id, role }) => {
                  const m = byId.get(id);
                  const nm = m?.name || id;
                  return (
                    <tr key={id}>
                      <td className="ppl-avatar-cell"><span className="ppl-avatar">{nm.slice(0, 1).toUpperCase()}</span></td>
                      <td className="ppl-name">{nm}</td>
                      <td className="ppl-dim">{m?.email || ''}</td>
                      <td>
                        {canEdit ? (
                          <select className="ppl-select" value={role} disabled={busy}
                            onChange={(e) => act({ op: 'team-role', teamId: t.id, userId: id, role: e.target.value })}>
                            <option value="manager">manager</option>
                            <option value="member">member</option>
                          </select>
                        ) : (
                          <span className="ppl-role">{role}</span>
                        )}
                      </td>
                      <td className="ppl-actions">
                        {canEdit && (
                          <button type="button" className="ppl-x" title="Remove from team" disabled={busy}
                            onClick={() => act({ op: 'team-unassign', teamId: t.id, userId: id })}><X size={12} /></button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {canEdit && (
              adding === t.id ? (
                <select className="ppl-select" defaultValue="" disabled={busy}
                  onChange={(e) => { if (e.target.value) act({ op: 'team-assign', teamId: t.id, userIds: [e.target.value] }); setAdding(null); }}
                  onBlur={() => setAdding(null)}>
                  <option value="" disabled>Add member…</option>
                  {members.filter((m) => !t.memberIds.includes(m.id)).map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                </select>
              ) : (
                <button type="button" className="ppl-add" onClick={() => setAdding(t.id)}><Plus size={11} /> Add member</button>
              )
            )}
          </div>
        );
      })}
    </>
  );
}

export default function People({ goto, isAdmin, myId, mode = 'roles' }) {
  const roster = useRoster();
  const teamsState = useTeams();
  const onChanged = () => { roster.reload(); teamsState.reload(); };

  return (
    <div className="single-col">
      <WinHeader
        title={mode === 'roles' ? 'Roles' : 'Teams'}
        subtitle={mode === 'roles'
          ? 'Org roles across the roster — same permissions as the web'
          : 'Create teams and assign members — same permissions as the web'}
      />
      <main className="content">
        {mode === 'roles'
          ? <PeopleTab isAdmin={isAdmin} myId={myId} goto={goto} roster={roster} teams={teamsState.teams} onChanged={onChanged} />
          : <TeamsTab isAdmin={isAdmin} roster={roster} teamsState={teamsState} onChanged={onChanged} />}
      </main>
    </div>
  );
}
