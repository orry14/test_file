import snapshot from '@/mock/team-snapshot.json';
import type { TeamSnapshot } from '@appTypes/models';

// ─── Team snapshot source ────────────────────────────────
// The single seam to a live backend. Today it returns the bundled fixture;
// swap the body for a fetch of the Manager Hub WS `/state` payload or the
// sync server's digest — same TeamSnapshot shape, every view unchanged.
export const teamApi = {
  getSnapshot: async (): Promise<TeamSnapshot> => {
    return snapshot as unknown as TeamSnapshot;
  },
};
