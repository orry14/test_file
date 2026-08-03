import React, { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { WinHeader } from './WinChrome.jsx';

// Read-only roster with roles — the web's Roles page, minus the writes. Role
// changes stay on the web: the device door only ever reads.

const ROLE_ORDER = { owner: 0, admin: 1, manager: 2, member: 3 };

export default function People({ goto }) {
  const [members, setMembers] = useState(null);
  const [error, setError] = useState(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let dead = false;
    window.tokenAPI.syncMembersList()
      .then((r) => {
        if (dead) return;
        if (r && r.error) setError('Couldn’t load the roster right now.');
        else setMembers(r.members || []);
      })
      .catch(() => { if (!dead) setError('Couldn’t load the roster right now.'); });
    return () => { dead = true; };
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = [...(members || [])].sort(
      (a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || a.name.localeCompare(b.name),
    );
    if (!q) return all;
    return all.filter((m) =>
      [m.name, m.email, m.role, ...(m.teams || [])].join(' ').toLowerCase().includes(q),
    );
  }, [members, query]);

  return (
    <div className="single-col">
      <WinHeader title="People" subtitle="Roles and teams across the org — read-only; changes happen on the web app" />
      <main className="content">
        {error && <div className="empty">{error}</div>}
        {!error && members === null && <div className="empty">Loading the roster…</div>}
        {!error && members !== null && (
          <>
            <div className="ppl-search">
              <Search size={14} aria-hidden />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name, email, role or team"
              />
            </div>
            <table className="ppl-table">
              <thead>
                <tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Teams</th></tr>
              </thead>
              <tbody>
                {shown.map((m) => (
                  <tr key={m.id} onClick={() => goto && goto('dashboard', m.id)}>
                    <td className="ppl-name">{m.name}</td>
                    <td className="ppl-dim">{m.email}</td>
                    <td><span className={`ppl-role ppl-role-${m.role}`}>{m.role}</span></td>
                    <td className="ppl-dim">{m.status}</td>
                    <td className="ppl-dim">{(m.teams || []).join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="ppl-count">{shown.length} of {members.length} people</p>
          </>
        )}
      </main>
    </div>
  );
}
