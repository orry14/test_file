import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PRD_SECTIONS } from '@ropeteam/contracts';
import { RopeteamRepository } from './ropeteam.repository.js';
import { RopeteamService } from './ropeteam.service.js';
import { DocLlmClient } from './doc-llm.client.js';
import { looksLikeRefusal } from './story.service.js';
import { ProjectRegistry, normalizeProjectKey } from './project-registry.js';
import { clipSnapshotToFloor, historyFloorMsFrom } from './history-floor.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { AppConfigService } from '../config/config.service.js';
import { currentOrgId } from '../../common/context/org-context.js';
import { ROPETEAM_EVENTS, type ProjectDocSavedEvent } from './ropeteam.events.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type {
  DecisionEntry,
  PrdSection,
  ProjectDoc,
  ProjectDocKind,
  RopeProject,
  SessionSummary,
} from './ropeteam.types.js';

/**
 * What the member's desktop should do about project docs right now. Same
 * contract as StoryPreparation: a union rather than thrown errors, so the
 * device's proactive loop treats "nothing to do" as a quiet skip. The server
 * picks WHICH (project, kind) needs work — the preparePrep precedent — so the
 * device never has to know the registry or the cooldowns.
 */
export type DocPreparation =
  | {
      status: 'ok';
      projectKey: string;
      projectName: string;
      kind: ProjectDocKind;
      prompt: string;
      model: string;
      /** The revision this evidence was prepared against — 0 for a first draft. */
      rev: number;
      evidence: { sessions: number; members: number };
    }
  | { status: 'up_to_date' }
  | { status: 'insufficient' };

export const DOC_KINDS: readonly ProjectDocKind[] = ['prd', 'decisions'] as const;

/**
 * Minimum age before a doc is eligible to auto-regenerate. Docs describe a
 * project, not a window, so without this an actively-worked project would
 * rebuild its PRD on every idle gap. Manual refresh (`force`) bypasses age —
 * never staleness or membership. A retraction-marked `stale` doc also bypasses
 * it: pruned citations should not wait four hours to heal.
 */
const MIN_DOC_AGE_MS = 4 * 60 * 60_000;

/** How many sessions the evidence shows, newest first — the input-size cap. */
const MAX_EVIDENCE_SESSIONS = 40;
/** Citations stored on the doc for retraction to prune. */
const MAX_CITED_SESSIONS = 60;

const SECTION_BODY_MAX = 4000;
const CHANGE_NOTE_MAX = 200;
const MAX_CHANGE_NOTES = 12;
const ENTRY_TITLE_MAX = 120;
const ENTRY_DETAIL_MAX = 600;
const MAX_ENTRY_SESSIONS = 12;
/** Total entries a decision log holds. At the cap new entries are refused —
 *  append-only means the past is never dropped to make room. */
const MAX_ENTRIES = 300;
/** New entries accepted per revision — one sitting rarely decides more. */
const MAX_NEW_ENTRIES_PER_REV = 5;

/** Same self-excerpt budgets as a story: enough to ground, never to quote. */
const DOC_EXCERPT_SESSIONS = 4;
const DOC_EXCERPT_PER_SESSION = 1000;
const DOC_EXCERPT_TOTAL = 4000;

const str = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.trim().slice(0, max) : '';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Significance ≈ token volume + sub-task count — spend never picks the evidence. */
const significance = (s: SessionSummary): number =>
  (s.tokens?.total || 0) / 1000 + (s.subTasks?.length ?? 0) * 0.25;

/** Append-only identity for a decision entry — survives model re-emission. */
const entryKey = (e: { date?: string; title?: string }): string =>
  `${(e.date ?? '').trim()}|${(e.title ?? '').trim().toLowerCase()}`;

@Injectable()
export class DocService {
  private readonly logger = new Logger(DocService.name);

  constructor(
    private readonly repo: RopeteamRepository,
    private readonly ropeteam: RopeteamService,
    private readonly teams: TeamsService,
    private readonly llm: DocLlmClient,
    private readonly cfg: AppConfigService,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * Pick the stalest (project, kind) the caller may generate for and hand back
   * the exact prompt to run — or say there is nothing to do. With an explicit
   * `projectKey` (the manual button) only that project is considered.
   */
  async prepareDoc(
    actorId: string,
    opts: { projectKey?: string; kind?: ProjectDocKind; force?: boolean },
    actorRole?: OrgRole,
  ): Promise<DocPreparation> {
    const projects = await this.repo.listProjects();
    const registry = new ProjectRegistry(projects);
    const staff = callerIsOrgStaff(actorRole);

    let candidates: RopeProject[];
    if (opts.projectKey) {
      const project = registry.resolve(opts.projectKey);
      if (!project) return { status: 'insufficient' };
      const isMember = project.members.some((m) => m.memberId === actorId);
      if (!isMember && !staff) throw new ForbiddenException('Not your project.');
      candidates = [project];
    } else {
      // Proactive tick: only projects the member is actually on — their own
      // machine writes docs for their own work, same as reports and stories.
      candidates = projects.filter((p) => p.members.some((m) => m.memberId === actorId));
    }

    const kinds: readonly ProjectDocKind[] = opts.kind ? [opts.kind] : DOC_KINDS;
    const now = Date.now();
    let picked: { project: RopeProject; kind: ProjectDocKind; doc: ProjectDoc | null } | null =
      null;
    let pickedAge = -1;
    for (const project of candidates) {
      const lastActivity = Math.max(
        0,
        ...project.members.map((m) => Date.parse(m.lastActiveAt)).filter((t) => !Number.isNaN(t)),
      );
      for (const kind of kinds) {
        const doc = await this.repo.getProjectDoc(project.key, kind);
        if (doc) {
          const updated = Date.parse(doc.updatedAt);
          const fresh = !doc.stale && !Number.isNaN(updated) && lastActivity <= updated;
          if (fresh) continue;
          const youngerThanCooldown =
            !Number.isNaN(updated) && now - updated < MIN_DOC_AGE_MS && !doc.stale && !opts.force;
          if (youngerThanCooldown) continue;
        }
        // Stalest first: no doc at all beats any dated one.
        const age = doc ? now - (Date.parse(doc.updatedAt) || 0) : Number.MAX_SAFE_INTEGER;
        if (age > pickedAge) {
          picked = { project, kind, doc };
          pickedAge = age;
        }
      }
    }
    if (!picked) return { status: 'up_to_date' };

    const { project, kind, doc } = picked;
    const { lines, sessionIds, owners, memberCount } = await this.collectEvidence(
      registry,
      project,
    );
    if (!sessionIds.length) return { status: 'insufficient' };

    // Ground with a few excerpts from the GENERATING member's own conversations
    // only — same self-only door stories use, so no peer read surface appears.
    // Candidates are pre-filtered to the actor's own sessions; the door would
    // skip anyone else's anyway, but they would spend the budget doing it.
    const excerpts = await this.ropeteam.getOwnTranscriptExcerpts(
      actorId,
      sessionIds.filter((id) => owners.get(id) === actorId).slice(0, DOC_EXCERPT_SESSIONS),
      { perSession: DOC_EXCERPT_PER_SESSION, total: DOC_EXCERPT_TOTAL },
    );
    const evidence = [...lines];
    for (const [sessionId, excerpt] of excerpts) {
      evidence.push(`conversation excerpt from session ${sessionId}:\n${excerpt}`);
    }

    const prompt =
      kind === 'prd'
        ? this.llm.buildPrdPrompt({
            projectName: project.name,
            evidence: evidence.join('\n'),
            previousSections: doc?.sections?.length ? JSON.stringify(doc.sections) : undefined,
          })
        : this.llm.buildDecisionsPrompt({
            projectName: project.name,
            priorEntries: JSON.stringify(doc?.entries ?? []),
            evidence: evidence.join('\n'),
          });

    return {
      status: 'ok',
      projectKey: project.key,
      projectName: project.name,
      kind,
      prompt,
      model: this.llm.model,
      rev: doc?.rev ?? 0,
      evidence: { sessions: sessionIds.length, members: memberCount },
    };
  }

  /**
   * Persist a doc a device (or the server fallback) generated. The payload is
   * UNTRUSTED: sections are mapped onto the server's own skeleton, decision
   * entries are append-only against what is stored, citations are clamped to
   * sessions the project's evidence actually holds, and refusal text is
   * discarded. Returns null when the payload changed nothing — a no-op, not an
   * error, so "no new decisions" costs no revision.
   */
  async saveDoc(
    actorId: string,
    projectKey: string,
    kind: ProjectDocKind,
    payload: unknown,
    model?: string,
    source: 'device' | 'server' = 'device',
    actorRole?: OrgRole,
  ): Promise<ProjectDoc | null> {
    const projects = await this.repo.listProjects();
    const registry = new ProjectRegistry(projects);
    const project = registry.resolve(projectKey);
    if (!project) throw new NotFoundException('Unknown project.');
    const isMember = project.members.some((m) => m.memberId === actorId);
    if (!isMember && !callerIsOrgStaff(actorRole)) {
      throw new ForbiddenException('Not your project.');
    }

    const body = (payload ?? {}) as {
      sections?: unknown;
      entries?: unknown;
      changeNote?: unknown;
    };
    const current = await this.repo.getProjectDoc(project.key, kind);
    // Recomputed here rather than trusted from the push: the set of sessions a
    // citation may name is the server's fact.
    const { sessionIds } = await this.collectEvidence(registry, project);
    const knownIds = new Set(sessionIds);

    let sections: PrdSection[] | undefined;
    let entries: DecisionEntry[] | undefined;
    let changed = false;

    if (kind === 'prd') {
      const given = Array.isArray(body.sections) ? (body.sections as unknown[]) : [];
      const byKey = new Map<string, string>();
      for (const raw of given) {
        const s = (raw ?? {}) as { key?: unknown; body?: unknown };
        const key = str(s.key, 40);
        if (key) byKey.set(key, str(s.body, SECTION_BODY_MAX));
      }
      // The skeleton is the server's: unknown keys are dropped, missing ones
      // render empty rather than letting the model reshape the document.
      sections = PRD_SECTIONS.map((s) => ({
        key: s.key,
        title: s.title,
        body: byKey.get(s.key) ?? '',
      }));
      if (!sections.some((s) => s.body)) {
        throw new UnprocessableEntityException('Generated PRD carried no content; discarded.');
      }
      changed = !current || JSON.stringify(current.sections ?? []) !== JSON.stringify(sections);
    } else {
      const stored = current?.entries ?? [];
      const storedKeys = new Set(stored.map(entryKey));
      const given = Array.isArray(body.entries) ? (body.entries as unknown[]) : [];
      const fresh: DecisionEntry[] = [];
      for (const raw of given) {
        if (fresh.length >= MAX_NEW_ENTRIES_PER_REV) break;
        if (stored.length + fresh.length >= MAX_ENTRIES) break;
        const e = (raw ?? {}) as {
          date?: unknown;
          title?: unknown;
          detail?: unknown;
          sessionIds?: unknown;
        };
        const title = str(e.title, ENTRY_TITLE_MAX);
        const detail = str(e.detail, ENTRY_DETAIL_MAX);
        if (!title || !detail) continue;
        const dateRaw = str(e.date, 10);
        const date = DATE_RE.test(dateRaw) ? dateRaw : new Date().toISOString().slice(0, 10);
        const candidate = { date, title, detail };
        if (storedKeys.has(entryKey(candidate))) continue;
        const ids = (Array.isArray(e.sessionIds) ? e.sessionIds : [])
          .map((v) => str(v, 80))
          .filter((id) => id && knownIds.has(id))
          .slice(0, MAX_ENTRY_SESSIONS);
        fresh.push({ ...candidate, sessionIds: ids });
        storedKeys.add(entryKey(candidate));
      }
      // Stored entries are authoritative and kept VERBATIM — whatever the model
      // echoed back. Append-only is enforced here, not asked for.
      entries = [...stored, ...fresh];
      changed = fresh.length > 0;
    }

    const note = str(body.changeNote, CHANGE_NOTE_MAX);
    const prose =
      kind === 'prd'
        ? (sections ?? []).map((s) => s.body).join('\n') + '\n' + note
        : (entries ?? [])
            .slice((current?.entries ?? []).length)
            .map((e) => `${e.title} ${e.detail}`)
            .join('\n') +
          '\n' +
          note;
    if (looksLikeRefusal(prose)) {
      throw new UnprocessableEntityException(
        'The generated document was a refusal rather than content; discarded.',
      );
    }

    if (!changed) return current;

    const now = new Date().toISOString();
    if (current) await this.repo.savePrevProjectDoc(current);
    const doc: ProjectDoc = {
      id: `${project.key}:${kind}`,
      projectKey: project.key,
      projectName: project.name,
      kind,
      rev: (current?.rev ?? 0) + 1,
      sections,
      entries,
      changeNotes: [
        ...(current?.changeNotes ?? []),
        note || (kind === 'prd' ? 'Revised.' : 'New decisions recorded.'),
      ].slice(-MAX_CHANGE_NOTES),
      citedSessionIds: sessionIds.slice(0, MAX_CITED_SESSIONS),
      model:
        str(model, 60) ||
        (source === 'server' ? this.llm.model : `${this.llm.model} (member device)`),
      source,
      // A human sign-off applies to the revision that was read, never to
      // whatever the model writes next.
      status: 'draft',
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    const saved = await this.repo.saveProjectDoc(doc);
    const event: ProjectDocSavedEvent = {
      orgId: currentOrgId(),
      projectKey: project.key,
      projectName: project.name,
      kind,
      rev: saved.rev,
      note: saved.changeNotes[saved.changeNotes.length - 1] ?? '',
    };
    this.events.emit(ROPETEAM_EVENTS.PROJECT_DOC_SAVED, event);
    return saved;
  }

  /**
   * Both docs for one project. The read door is the project room's: org staff,
   * the project's own roster, or a teammate of someone on it — the same people
   * who already see these sessions on the room's Work tab.
   */
  async getDocs(
    actorId: string,
    projectKey: string,
    actorRole?: OrgRole,
  ): Promise<{ prd: ProjectDoc | null; decisions: ProjectDoc | null }> {
    const project = await this.assertReadable(actorId, projectKey, actorRole);
    const [prd, decisions] = await Promise.all([
      this.repo.getProjectDoc(project.key, 'prd'),
      this.repo.getProjectDoc(project.key, 'decisions'),
    ]);
    return { prd, decisions };
  }

  /**
   * Mark a revision reviewed (or back to draft). Tighter than the read door on
   * purpose: sign-off comes from someone on the project, or org staff.
   */
  async setReviewed(
    actorId: string,
    projectKey: string,
    kind: ProjectDocKind,
    reviewed: boolean,
    actorRole?: OrgRole,
  ): Promise<ProjectDoc> {
    const projects = await this.repo.listProjects();
    const registry = new ProjectRegistry(projects);
    const project = registry.resolve(projectKey);
    if (!project) throw new NotFoundException('Unknown project.');
    const isMember = project.members.some((m) => m.memberId === actorId);
    if (!isMember && !callerIsOrgStaff(actorRole)) {
      throw new ForbiddenException('Only the project’s own members can review its docs.');
    }
    const doc = await this.repo.getProjectDoc(project.key, kind);
    if (!doc) throw new NotFoundException('No document to review yet.');
    const updated: ProjectDoc = reviewed
      ? { ...doc, status: 'reviewed', reviewedBy: actorId, reviewedAt: new Date().toISOString() }
      : { ...doc, status: 'draft', reviewedBy: undefined, reviewedAt: undefined };
    return this.repo.saveProjectDoc(updated);
  }

  /**
   * Server-side regeneration — the fallback for when no member device does it
   * (web Refresh, and the sweep). No-ops without a key; failures are quiet
   * skips like every sweep entry, but LOGGED — a generator that dies silently
   * is how the digest was lost for months.
   */
  async refreshDocInBackground(projectKey: string, kind: ProjectDocKind): Promise<boolean> {
    if (!this.llm.isConfigured()) return false;
    try {
      const prep = await this.prepareDoc('system', { projectKey, kind, force: true }, 'owner');
      if (prep.status !== 'ok') return false;
      const maxTokens = kind === 'prd' ? this.llm.prdMaxTokens : this.llm.decisionsMaxTokens;
      const data = await this.llm.generateJson(prep.prompt, maxTokens);
      await this.saveDoc('system', prep.projectKey, kind, data, this.llm.model, 'server', 'owner');
      return true;
    } catch (err) {
      this.logger.warn(
        `Project doc refresh failed (${projectKey}:${kind}): ${(err as Error).message}`,
      );
      return false;
    }
  }

  private async assertReadable(
    actorId: string,
    projectKey: string,
    actorRole?: OrgRole,
  ): Promise<RopeProject> {
    const projects = await this.repo.listProjects();
    const registry = new ProjectRegistry(projects);
    const project = registry.resolve(projectKey);
    if (!project) throw new NotFoundException('Unknown project.');
    if (callerIsOrgStaff(actorRole)) return project;
    const roster = new Set(project.members.map((m) => m.memberId));
    if (roster.has(actorId)) return project;
    const visible = await this.teams.listTeammateIds(actorId);
    for (const id of roster) if (visible.has(id)) return project;
    throw new ForbiddenException('This project is not visible to you.');
  }

  /**
   * The Tier-1 evidence block: every roster member's non-private, floored
   * sessions under any of the project's names — the same sessions the room's
   * Work tab shows, so the doc exposes nothing the room does not. No owner
   * names (docs describe the work, never the people), no costs, no tokens.
   */
  private async collectEvidence(
    registry: ProjectRegistry,
    project: RopeProject,
  ): Promise<{
    lines: string[];
    sessionIds: string[];
    owners: Map<string, string>;
    memberCount: number;
  }> {
    const accepted = new Set(registry.namesOf(project.key));
    const memberIds = new Set(project.members.map((m) => m.memberId));
    const floor = historyFloorMsFrom(
      (process.env.ROPETEAM_HISTORY_FROM ?? '').trim() || this.cfg.ropeteam.historyFrom,
    );
    const snapshots = await this.repo.listAllSnapshots();
    const sessions: SessionSummary[] = [];
    const owners = new Map<string, string>();
    for (const snap of snapshots) {
      if (!memberIds.has(snap.id)) continue;
      const clipped = clipSnapshotToFloor(snap, floor);
      for (const s of clipped.sessions ?? []) {
        if (s.private) continue;
        if (!s.project || !accepted.has(normalizeProjectKey(s.project))) continue;
        sessions.push(s);
        owners.set(s.sessionId, snap.id);
      }
    }
    sessions.sort((a, b) =>
      (b.endedAt ?? b.startedAt ?? '').localeCompare(a.endedAt ?? a.startedAt ?? ''),
    );
    const kept = sessions.slice(0, MAX_EVIDENCE_SESSIONS);
    const lines = kept.map((s) => {
      const day = (s.endedAt ?? s.startedAt ?? '').slice(0, 10) || 'undated';
      const parts = [`- session ${s.sessionId} (${day}): ${s.title || 'untitled work'}`];
      if (s.description) parts.push(`  summary: ${s.description}`);
      const subTasks = (s.subTasks ?? []).slice(0, 5).map((t) => t.summary);
      if (subTasks.length) parts.push(`  sub-tasks: ${subTasks.join(' · ')}`);
      if (s.committed) parts.push('  committed: yes');
      return parts.join('\n');
    });
    const header = `${kept.length} recent sessions by ${memberIds.size} contributor(s), newest first:`;
    return {
      lines: [header, ...lines],
      // Excerpt candidates rank by significance, citations keep recency order.
      sessionIds: [...kept]
        .sort((a, b) => significance(b) - significance(a))
        .map((s) => s.sessionId),
      owners,
      memberCount: memberIds.size,
    };
  }
}
