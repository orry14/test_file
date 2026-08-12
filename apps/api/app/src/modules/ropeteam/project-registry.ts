import type { RopeProject, SessionSummary } from './ropeteam.types.js';

/**
 * The canonical project entity. Project names arrive as whatever each desktop
 * minted at the time — manifest names on current builds, clone-folder and
 * subdirectory names on old ones — so "who works on X" was computed five ways
 * against raw strings. The registry folds observed names into one document per
 * project and every consumer keys through it.
 *
 * Folding is deliberately conservative: identity, unlike exclusion, must never
 * over-match — wrongly MERGING two projects has no symptom, where wrongly
 * splitting at least produces a card somebody questions. A shorter name folds
 * into a longer one on a hyphen boundary only when exactly ONE canonical key
 * matches; "api" on an org with ropeteam-api and comex-api stays its own
 * bucket. Names already observed for a project (aliases) keep matching
 * exactly, which is what heals "api" ≈ "ropeteam-api" once the link is seen.
 * Identity is never a model guess.
 */

export const normalizeProjectKey = (name: string): string => name.trim().toLowerCase();

// Bare tokens old clients minted from subdirectory names. One of these is
// ALREADY a cross-repo bucket ("app" measured spanning 11 repos), so folding
// it into a specific project would put that project's label on someone
// else's work — a wrong merge with no symptom. They keep their own bucket;
// linking them to a real repo is an admin decision, never a heuristic.
const GENERIC_KEYS = new Set([
  'app',
  'api',
  'web',
  'ui',
  'src',
  'home',
  'www',
  'frontend',
  'backend',
  'server',
  'client',
  'docs',
  'scripts',
  'lib',
  'main',
  'root',
  'test',
  'demo',
  'example',
  'template',
]);

const suffixOf = (shorter: string, longer: string): boolean =>
  !GENERIC_KEYS.has(shorter) && longer.endsWith(`-${shorter}`);

export class ProjectRegistry {
  private readonly byKey = new Map<string, RopeProject>(); // canonical key → doc
  private readonly byAlias = new Map<string, RopeProject>(); // alias key → doc
  private readonly dirty = new Set<RopeProject>();

  constructor(projects: RopeProject[]) {
    for (const p of projects) {
      this.byKey.set(p.key, p);
      for (const a of p.aliases) this.byAlias.set(a, p);
    }
  }

  /** Exact key or alias match — never a suffix guess. */
  resolve(rawName: string | undefined): RopeProject | null {
    if (!rawName) return null;
    const key = normalizeProjectKey(rawName);
    return this.byKey.get(key) ?? this.byAlias.get(key) ?? null;
  }

  /** The display name every consumer should use. Unknown names pass through. */
  canonicalName(rawName: string | undefined): string | undefined {
    return this.resolve(rawName)?.name ?? rawName;
  }

  /**
   * Record an observed name, folding it into an existing project when the
   * link is unambiguous. A more specific name arriving for a project known
   * under a shorter one upgrades the canonical (manifest names beat clone
   * folders); the old key stays as an alias so old clients keep landing.
   */
  absorb(rawName: string, at: string): RopeProject {
    const key = normalizeProjectKey(rawName);
    const exact = this.byKey.get(key) ?? this.byAlias.get(key);
    if (exact) return exact;

    // Hyphen-boundary fold, canonical keys only (an alias like "api" would
    // suck in every *-api repo), and only when exactly one project matches.
    const shorter = [...this.byKey.values()].filter((p) => suffixOf(p.key, key));
    const longer = [...this.byKey.values()].filter((p) => suffixOf(key, p.key));
    if (shorter.length === 1 && longer.length === 0) {
      // The incoming name is the fuller one — it becomes canonical.
      const p = shorter[0];
      this.byKey.delete(p.key);
      p.aliases = [...new Set([...p.aliases, p.key])];
      p.key = key;
      p.name = rawName.trim();
      p.updatedAt = at;
      this.byKey.set(key, p);
      for (const a of p.aliases) this.byAlias.set(a, p);
      this.dirty.add(p);
      return p;
    }
    if (longer.length === 1 && shorter.length === 0) {
      // The incoming name is the shorter one — it joins as an alias.
      const p = longer[0];
      p.aliases = [...new Set([...p.aliases, key])];
      p.updatedAt = at;
      this.byAlias.set(key, p);
      this.dirty.add(p);
      return p;
    }

    const created: RopeProject = {
      id: key,
      key,
      name: rawName.trim(),
      aliases: [],
      members: [],
      createdAt: at,
      updatedAt: at,
    };
    this.byKey.set(key, created);
    this.dirty.add(created);
    return created;
  }

  /**
   * One member's roster entries, recomputed from the sessions their snapshot
   * actually holds — so private exclusion, retraction, the history floor and
   * ageing past the cap all prune the roster for free. lastActiveAt keys on
   * LAST activity, never first: sessions span weeks.
   */
  setMemberActivity(memberId: string, sessions: SessionSummary[]): void {
    const active = new Map<string, string>(); // canonical key → lastActiveAt
    for (const s of sessions) {
      const p = this.resolve(s.project);
      if (!p) continue;
      const at = s.endedAt ?? s.startedAt ?? '';
      if (!at) continue;
      const cur = active.get(p.key);
      if (!cur || at > cur) active.set(p.key, at);
    }
    for (const p of this.byKey.values()) {
      const at = active.get(p.key);
      const idx = p.members.findIndex((m) => m.memberId === memberId);
      if (at) {
        if (idx >= 0 && p.members[idx].lastActiveAt === at) continue;
        if (idx >= 0) p.members[idx] = { memberId, lastActiveAt: at };
        else p.members.push({ memberId, lastActiveAt: at });
        this.dirty.add(p);
      } else if (idx >= 0) {
        p.members.splice(idx, 1);
        this.dirty.add(p);
      }
    }
  }

  /** Every name this project has been seen under — for exclusion matching. */
  namesOf(rawName: string | undefined): string[] {
    const p = this.resolve(rawName);
    if (!p) return rawName ? [normalizeProjectKey(rawName)] : [];
    return [p.key, ...p.aliases];
  }

  /** Docs mutated since load — what the caller persists. */
  changed(): RopeProject[] {
    return [...this.dirty];
  }
}

/**
 * A read-only canonicalizer for consumers that only rename — the digest
 * prompt, stored digest healing, insights. One deriver, shared with ingest.
 */
export function canonicalizerFrom(projects: RopeProject[]): (raw: string) => string {
  const reg = new ProjectRegistry(projects);
  return (raw: string) => reg.canonicalName(raw) ?? raw;
}
