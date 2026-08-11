import { useEffect, useState } from 'react';

export const REFRESH_MS = 30000;

// Real team data, over the backend. Polls the same way every other window here
// does; `syncTeamSnapshot` itself no-ops to `{skipped: ...}` when sync's off,
// not enrolled, or (server-checked) the account isn't allowed the read.
export function useTeamSnapshot() {
  const [team, setTeam] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const snap = await window.tokenAPI.syncTeamSnapshot();
        if (cancelled) return;
        if (snap && snap.team) {
          setTeam(snap.team);
          setError(null);
        } else {
          // Never pipe the upstream string through: it is written for a log,
          // and every consumer renders this straight to a manager.
          setError('No team data yet');
        }
      } catch (e) {
        if (!cancelled) setError('Couldn’t load your team right now.');
      } finally {
        if (!cancelled) { setLoading(false); setRefreshedAt(Date.now()); }
      }
    };
    poll();
    const id = setInterval(poll, REFRESH_MS);
    return () => { cancelled = true; clearInterval(id); };
  }, [tick]);

  return { team, loading, error, refreshedAt, reload: () => { setLoading(true); setTick((t) => t + 1); } };
}
