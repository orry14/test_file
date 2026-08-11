import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, Download, FileUp, Loader2, Plus, Upload, UserPlus, X,
} from 'lucide-react';
import {
  RolesPage,
  TeamsPage,
  type RolesDataSource,
  type RolesOrgNode,
  type RolesPageMember,
  type TeamsDataSource,
  type TeamsPageMember,
  type TeamsPageTeam,
} from '@ropeteam/ui';
import { WinHeader } from './WinChrome';
import ClimbPanel from './ClimbPanel';

// The web's Roles + Teams pages on the desktop, over the device door. Writes
// call the same server methods the web does; the enrolled role authorizes.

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

// The shared @ropeteam/ui Teams page on this app's data. This wrapper keeps
// the window chrome, the tokenAPI writes and the roster-admin modals it
// shares with the Roles pane; the master–detail, stats and team modals live
// in the package. No email invites here — adding people is the roster door.
function TeamsPane({ myId, isAdmin, goto, roster, teamsState, onChanged }: { myId?: string; isAdmin?: boolean; goto?: (mode: string, arg?: any, tab?: string) => void; roster: any; teamsState: any; onChanged: () => void }) {
  const teams = teamsState.teams;
  const members = roster.members || [];
  // A failed roster load must not masquerade as empty teams.
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (roster.error) setError(roster.error); }, [roster.error]);
  const [toast, setToast] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showInvite, setShowInvite] = useState(false);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const people = useMemo<TeamsPageMember[]>(() => (members || []).map((m: any) => ({
    id: m.id,
    name: m.name,
    email: m.email,
    avatarUrl: m.avatarUrl || m.avatarDataUrl,
    role: m.role,
    invited: m.status === 'invited',
  })), [members]);

  const source = useMemo<TeamsDataSource>(() => ({
    // No description column on this store — create takes the name alone.
    createTeam: async (name, _description, memberIds) => {
      const created = await op({ op: 'team-create', name });
      if (created?.id && memberIds.length > 0) {
        // The team exists even when staffing it fails — surface the refusal
        // but hand the id back so the page still selects the new team.
        try { await op({ op: 'team-assign', teamId: created.id, userIds: memberIds }); }
        catch (e) { setError(e.message); }
      }
      onChanged();
      return { id: created?.id };
    },
    renameTeam: async (teamId, name) => { await op({ op: 'team-rename', teamId, name }); onChanged(); },
    deleteTeam: async (teamId) => { await op({ op: 'team-delete', teamId }); onChanged(); },
    assignMembers: async (teamId, memberIds) => { await op({ op: 'team-assign', teamId, userIds: memberIds }); onChanged(); },
    unassignMember: async (teamId, userId) => { await op({ op: 'team-unassign', teamId, userId }); onChanged(); },
    setMemberRole: async (teamId, userId, role) => { await op({ op: 'team-role', teamId, userId, role }); onChanged(); },
  }), [onChanged]);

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
      {/* Same base size the Overview window sets — the shared page's own type
          classes size everything else. */}
      <main className="content" style={{ fontSize: 13 }}>
        <TeamsPage
          teams={(teams || []) as TeamsPageTeam[]}
          roster={people}
          source={source}
          loading={teams === null}
          loadingSlot={<div className="empty">Loading teams…</div>}
          error={error}
          onDismissError={() => setError(null)}
          climbSlot={<ClimbPanel goto={goto} myId={myId} />}
          canManageTeam={(t) => !!isAdmin || t.myRole === 'manager' || t.myRole === 'admin'}
          canDeleteTeam={() => !!isAdmin}
          canCreate={!!isAdmin}
          supportsDescription={false}
          createOpen={showCreate}
          onCreateClose={() => setShowCreate(false)}
          onOpenMember={(id) => goto && goto('dashboard', id, 'teams2')}
          notify={(_kind, text) => setToast(text)}
        />
      </main>

      {showImport && (
        <ImportRosterModal
          onClose={() => setShowImport(false)}
          onDone={() => { setToast('Roster imported'); onChanged(); }}
        />
      )}
      {showInvite && (
        <AddPeopleModal
          teams={teams}
          onClose={() => setShowInvite(false)}
          onDone={() => { setToast('Members added'); onChanged(); }}
        />
      )}
      {toast && <div className="tms-toast">{toast}</div>}
    </div>
  );
}

// The shared @ropeteam/ui Roles page on this app's data. Same shape as
// TeamsPane: window chrome and roster-admin modals here, the list and
// reporting-line panels in the package.
function RolesPane({ myId, isAdmin, goto, roster, teamsState, onChanged }: { myId?: string; isAdmin?: boolean; goto?: (mode: string, arg?: any, tab?: string) => void; roster: any; teamsState: any; onChanged: () => void }) {
  const members = roster.members;
  const [showAdd, setShowAdd] = useState(false);
  const [showImport, setShowImport] = useState(false);

  const people = useMemo<RolesPageMember[]>(() => (members || []).map((m: any) => ({
    id: m.id,
    name: m.name,
    email: m.email,
    avatarUrl: m.avatarUrl || m.avatarDataUrl,
    admin: m.role === 'admin' || m.role === 'owner',
    // The owner's role isn't changeable and they can't be removed.
    roleLocked: m.role === 'owner',
    roleLabel: m.role ? m.role.charAt(0).toUpperCase() + m.role.slice(1) : undefined,
    invited: m.status === 'invited',
    hiddenFromPeers: m.hideFromPeers,
    teams: m.teams,
  })), [members]);

  const nodes = useMemo<RolesOrgNode[]>(() => (members || []).map((m: any) => ({
    id: m.id,
    name: m.name,
    avatarUrl: m.avatarUrl || m.avatarDataUrl,
    parentId: m.managerId || null,
    teams: m.teams,
  })), [members]);
  const unassigned = useMemo(() => nodes.filter((n) => !n.parentId), [nodes]);

  const source = useMemo<RolesDataSource>(() => ({
    setPlatformRole: async (userId, role) => { await op({ op: 'role-set', userId, role }); onChanged(); },
    setPeerVisibility: async (userId, hidden) => { await op({ op: 'user-hide-set', userId, hidden }); onChanged(); },
    removeFromRoster: async (userId) => { await op({ op: 'user-remove', userId }); onChanged(); },
    setManager: async (userId, managerId) => {
      const r = await window.tokenAPI.syncSetManager(userId, managerId);
      if (!r || r.ok === false) throw new Error((r && r.error) || 'That reporting line was refused.');
      onChanged();
    },
  }), [onChanged]);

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
      <main className="content" style={{ fontSize: 13 }}>
        {roster.error ? (
          // A failed roster load must not masquerade as an empty roster.
          <div className="empty">{roster.error}</div>
        ) : (
          <RolesPage
            roster={people}
            source={source}
            viewerId={myId}
            viewerIsAdmin={!!isAdmin}
            orgNodes={members ? nodes : undefined}
            unassigned={members ? unassigned : undefined}
            canEditLines={!!isAdmin}
            showHeader={false}
            loading={members === null}
            loadingSlot={<div className="empty">Loading the roster…</div>}
            onOpenMember={(id) => goto && goto('dashboard', id, 'roles')}
          />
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

export default function People({ goto, isAdmin, myId, mode = 'roles' }: { goto?: (mode: string, arg?: any, tab?: string) => void; isAdmin?: boolean; myId?: string; mode?: string }) {
  const roster = useRoster();
  const teamsState = useTeams();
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
    <RolesPane
      myId={myId} isAdmin={isAdmin} goto={goto} roster={roster}
      teamsState={teamsState} onChanged={onChanged}
    />
  );
}
