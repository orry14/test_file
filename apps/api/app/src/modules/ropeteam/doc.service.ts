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
import { grantRevoked } from './project-standing.js';
import { normalizeConfidence, unsupportedCompletionClaims } from './doc-claims.js';
import { clipSnapshotToFloor, historyFloorMsFrom } from './history-floor.js';
import { callerIsOrgStaff } from '../teams/org-staff.js';
import { TeamsService } from '../teams/teams.service.js';
import { ProjectAccessService } from './project-access.service.js';
import { AppConfigService } from '../config/config.service.js';
import { currentOrgId } from '../../common/context/org-context.js';
import { ROPETEAM_EVENTS, type ProjectDocSavedEvent } from './ropeteam.events.js';
import type { OrgRole } from '../orgs/orgs.types.js';
import type {
  DecisionEntry,
  PrdConfidence,
  PrdSection,
  ProjectDoc,
  ProjectDocKind,
  ProjectListing,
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
    private readonly projectAccess: ProjectAccessService,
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
      const isMember = await this.mayWriteProject(project, actorId);
      if (!isMember && !staff) throw new ForbiddenException('Not your project.');
      candidates = [project];
    } else {
      // Proactive tick: only projects the member is actually on — their own
      // machine writes docs for their own work, same as reports and stories.
      // Roster first so the grant lookup runs only for the handful of projects
      // that could qualify, not for every project in the org.
      const onRoster = projects.filter((p) => p.members.some((m) => m.memberId === actorId));
      const native = await Promise.all(onRoster.map((p) => this.mayWriteProject(p, actorId)));
      candidates = onRoster.filter((_, i) => native[i]);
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
          // A REVIEWED doc is a human commitment — a person signed off on this
          // revision. The automatic generators (the device's idle loop, the
          // server sweep) must never steamroll it: they select docs here, so a
          // reviewed doc is simply not eligible for automatic regeneration.
          // Only an explicit human Refresh (`force`) may regenerate it, and
          // that intentionally resets it to draft. This is the "preserve
          // reviewed sections rather than rewrite" rule from the docs brief.
          if (doc.status === 'reviewed' && !opts.force) continue;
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
    const isMember = await this.mayWriteProject(project, actorId);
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
    const { sessionIds, hasCommits: evidenceHasCommits } = await this.collectEvidence(
      registry,
      project,
    );
    const knownIds = new Set(sessionIds);

    let sections: PrdSection[] | undefined;
    let entries: DecisionEntry[] | undefined;
    let changed = false;

    if (kind === 'prd') {
      const given = Array.isArray(body.sections) ? (body.sections as unknown[]) : [];
      const byKey = new Map<string, string>();
      const gradeByKey = new Map<string, PrdConfidence>();
      for (const raw of given) {
        const s = (raw ?? {}) as { key?: unknown; body?: unknown; confidence?: unknown };
        const key = str(s.key, 40);
        if (key) {
          byKey.set(key, str(s.body, SECTION_BODY_MAX));
          gradeByKey.set(key, normalizeConfidence(s.confidence));
        }
      }
      // The skeleton is the server's: unknown keys are dropped, missing ones
      // render empty rather than letting the model reshape the document.
      sections = PRD_SECTIONS.map((s) => ({
        key: s.key,
        title: s.title,
        body: byKey.get(s.key) ?? '',
        // An ungraded section is `inferred`, never `observed`: the benefit of
        // the doubt must not be the default for the one grade that licenses a
        // completion claim.
        confidence: gradeByKey.get(s.key) ?? 'inferred',
      }));
      if (!sections.some((s) => s.body)) {
        throw new UnprocessableEntityException('Generated PRD carried no content; discarded.');
      }

      // A completion claim needs a witness. `committed: yes` is the only signal
      // in the evidence produced by the member's own git rather than by a model
      // summarising a session title, so it is the only thing that can license
      // "this is built". See doc-claims.ts for the failure this prevents.
      const violations = unsupportedCompletionClaims({
        sections,
        hasCommittedEvidence: evidenceHasCommits,
      });
      if (violations.length) {
        // Rejected the same way a refusal is: the device treats a throw as an
        // error and regenerates on its next tick, so the document keeps its
        // previous revision rather than gaining a false one.
        const detail = violations.map((v) => `${v.key} ("${v.phrase}")`).join(', ');
        this.logger.warn(`Discarded PRD with unsupported completion claims: ${detail}`);
        throw new UnprocessableEntityException(
          `Generated PRD claimed work was complete without evidence: ${detail}. ` +
            'Say planned, in progress, or not verified instead.',
        );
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
   * Every project this member may READ, plus every one they may merely ASK
   * about — kept in two disjoint lists that are never merged.
   *
   * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
   * Every context tool takes a `projectKey`, and nothing ever told the model
   * what keys exist. The measured consequence was that Claude GUESSED — in the
   * audit it guessed "ropeteam" while sitting in a checkout named
   * "ropeteam-monorepo", which is a different project with different documents.
   * A wrong guess is not a failed lookup; it is confidently reading the wrong
   * project's context. Discovery removes the guess.
   *
   * ── WHY IT CANNOT LEAK ─────────────────────────────────────────────────────
   * `mine` is computed by asking `canRead` — the SAME door every other read
   * goes through, so a project can never be listed as readable unless it truly
   * is, and a revoke removes it here on the very next call for free.
   *
   * `discoverable` is a strictly weaker tier: a project must have opted in via
   * `discoverable`, the caller must NOT already be able to read it, and all
   * that is returned is the name, the key and a head-count. It exists so a new
   * joiner can ask for access to something they can see the name of, which is
   * the deadlock that made a request flow impossible before.
   */
  async listProjectsFor(
    actorId: string,
    actorRole?: OrgRole,
  ): Promise<{ mine: ProjectListing[]; discoverable: ProjectListing[] }> {
    const projects = await this.repo.listProjects();
    const mine: ProjectListing[] = [];
    const discoverable: ProjectListing[] = [];
    const staff = callerIsOrgStaff(actorRole);

    for (const project of projects) {
      const grant = await this.projectAccess.grantStatus(project.key, actorId);
      // The real door, not a reimplementation of it. Anything else would be a
      // second copy of the authorization rule, free to drift from the first.
      const readable = await this.canRead(actorId, project.key, actorRole);
      const listing: ProjectListing = {
        key: project.key,
        name: project.name,
        memberCount: project.members.length,
        via: staff
          ? 'staff'
          : grant === 'active'
            ? 'collaborator'
            : project.createdBy === actorId
              ? 'member'
              : 'discoverable',
        requestable: false,
        accessStatus: grant ?? undefined,
        lastActiveAt: project.members
          .map((m) => m.lastActiveAt)
          .sort()
          .at(-1),
      };

      if (readable) {
        mine.push(listing);
        continue;
      }
      // Not readable. It may be advertised only if it opted in — and a revoked
      // collaborator is deliberately still shown the door they may knock on
      // again, because they already know the project exists.
      //
      // The discoverable tier is NAME, KEY and HEAD-COUNT only. `lastActiveAt`
      // is dropped here: it is activity metadata, and telling a non-member how
      // recently a project they cannot read was worked on is a small but real
      // over-disclosure. It stays on `mine`, where the reader already has the
      // project's activity.
      if (project.discoverable === true) {
        // Built explicitly, not spread from `listing`: the discoverable tier
        // carries name, key and head-count only — `lastActiveAt` is left off.
        discoverable.push({
          key: listing.key,
          name: listing.name,
          memberCount: listing.memberCount,
          via: 'discoverable',
          requestable: true,
          accessStatus: listing.accessStatus,
        });
      }
    }

    const byName = (a: ProjectListing, b: ProjectListing): number => a.name.localeCompare(b.name);
    return { mine: mine.sort(byName), discoverable: discoverable.sort(byName) };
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
    const isMember = await this.mayWriteProject(project, actorId);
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
    // The background sweep forces past the cooldown, so it must check the one
    // thing force is allowed to bypass but the sweep is not: a human review.
    // A reviewed doc is never regenerated by the sweep — only by a person who
    // explicitly asks for a refresh.
    const existing = await this.repo.getProjectDoc(projectKey, kind);
    if (existing?.status === 'reviewed') return false;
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

  /**
   * The same door as assertReadable, as a boolean.
   *
   * Exists so the collaborators panel can ask "may this person see the project"
   * without duplicating the rule — one implementation, two callers, no drift.
   * Non-throwing because "no" is a legitimate answer there, not an error.
   */
  async canRead(actorId: string, projectKey: string, actorRole?: OrgRole): Promise<boolean> {
    try {
      await this.assertReadable(actorId, projectKey, actorRole);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * May this actor write to `project` — generate, save or review its docs?
   *
   * The write doors ask this rather than reading `project.members` directly,
   * because that roster records TOUCH, not permission: a collaborator who was
   * granted access, did work, and was then revoked is still on it. See
   * `projectStanding` for why a grant row, once it exists, is the authority.
   *
   * Deliberately WIDER than `isNativeProjectMember()`, which the project chat
   * door uses: an active collaborator who has done work here could write this
   * project's docs before Collab's revoke fix and still can — preserved
   * behaviour, not a new grant. The two differ because the artefacts differ.
   * The docs are the PROJECT's, and a collaborator is working on it; the room
   * is the TEAM's, and they are not on it. Only `withdrawn` is excluded here.
   */
  private async mayWriteProject(project: RopeProject, actorId: string): Promise<boolean> {
    // Writing (generate / save / review docs) is the FOUNDER, or a collaborator
    // who has ACTUALLY WORKED here — never a bare touch entry, and never a pure
    // reader.
    //
    //  · Founder → writes natively.
    //  · A pure grant is READ only: "a grant does not confer WRITE". A granted
    //    collaborator who has not yet done work (not on the roster) cannot sign
    //    off or push — reviewing and pushing stay work-or-staff.
    //  · A touch-only member (on the roster, no grant, not the founder) is the
    //    self-admission surface and writes NOTHING: `grant !== 'active'` gates it.
    //  · Revoked/withdrawn → no active grant → nothing.
    const grant = await this.projectAccess.grantStatus(project.key, actorId);
    // Revoke wins, and is checked BEFORE the founder short-circuit — the same
    // axis-0 the read door applies. A founder who also holds an explicit
    // revoked grant (reachable when an admin promotes a granted collaborator to
    // founder and then revokes them) is denied here just as they are on read,
    // so the two doors cannot disagree. `grantRevoked` is `revoked` only, so a
    // pending/declined grant never strips a genuine founder's native write.
    if (grantRevoked(grant)) return false;
    if (project.createdBy != null && project.createdBy === actorId) return true;
    const onRoster = project.members.some((m) => m.memberId === actorId);
    return grant === 'active' && onRoster;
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
    // One read, because three of the four axes below need the answer.
    const grant = await this.projectAccess.grantStatus(project.key, actorId);

    // 0. An explicit revoke DENIES, and beats every axis below it.
    //
    //    Without this, revoking was not reliably a revoke. Axis 3 admits anyone
    //    who shares a team with someone on the roster, so a revoked
    //    collaborator who happened to be a teammate of any project member kept
    //    reading the docs — and the audit found the whole suite blind to it,
    //    because no existing test ever created a team row (every
    //    `listTeammateIds` call returned just the caller, making axis 3
    //    vacuous).
    //
    //    The semantics chosen, and the reason: an admin who clicks Revoke is
    //    making a statement about THIS PROJECT, and the least surprising
    //    outcome is that access to this project ends. Org-level visibility is
    //    not withdrawn — the person keeps their team, their org chart and
    //    everything those legitimately show; what ends is this project's
    //    documents, decisions and file knowledge. That separation is the whole
    //    point of keeping the two channels distinct.
    //
    //    `grantRevoked` deliberately does NOT include `pending` or `declined`:
    //    an outstanding or turned-down invitation must never remove access the
    //    person already had. See project-standing.ts.
    //
    //    Org staff are checked ABOVE this line and are unaffected: revoking a
    //    project grant is not a way to strip an admin of admin.
    if (grantRevoked(grant)) {
      throw new ForbiddenException('Your access to this project was revoked.');
    }

    // 1. Collaboration grant — the narrow second axis. Scoped to THIS project
    //    and to this member, checked live on every read so a revoke lands on
    //    the next call. `listTeammateIds` is deliberately untouched: a
    //    collaborator gains the project's docs, not general visibility of the
    //    people on it.
    if (grant === 'active') return project;

    // 2. Native project membership — the FOUNDER, and only the founder.
    //
    //    This used to be `grant === null && roster.has(actorId)`, and that was
    //    the self-admission hole: `RopeProject.members` is a TOUCH roster that
    //    `setMemberActivity` grows from any session that merely NAMES the
    //    project, so an org member could read any project's context — decisions,
    //    contributors, changes, ignoring `discoverable` — by fabricating a
    //    session that names it. Roster membership is display and attribution;
    //    it must never, by itself, be authorization.
    //
    //    `createdBy` is the one native signal a fabricated session cannot forge:
    //    the server stamped it from the authenticated device that first
    //    established the project (see ProjectRegistry.absorb). Everyone who is
    //    NOT the founder reaches the project through an explicit grant (axis 1),
    //    the org chart (axis 3), or org staff (checked above). `grant === null`
    //    still guards it so a founder whose access was revoked stays revoked.
    if (grant === null && project.createdBy != null && project.createdBy === actorId) {
      return project;
    }

    // 3. The org chart. A revoked collaborator never reaches this axis — axis 0
    //    above hard-denies `revoked` first — so this is the path for someone
    //    with NO grant at all who genuinely shares a team with the people on
    //    this project. Revoking withdraws what the grant gave; it does not
    //    withdraw what the org structure independently gives a teammate.
    //
    //    `id !== actorId` is load-bearing, not a micro-optimisation.
    //    `listTeammateIds` seeds its set with the caller themselves, so without
    //    it a revoked collaborator who had done work on the project matched
    //    their OWN roster entry and walked straight back in — rule 2 above,
    //    re-entered through the side door. This axis asks whether someone ELSE
    //    on the roster is a teammate; the caller's own membership is rule 2's
    //    question and has already been answered.
    const visible = await this.teams.listTeammateIds(actorId);
    for (const id of roster) if (id !== actorId && visible.has(id)) return project;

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
    /**
     * Did any evidence session actually LAND a commit?
     *
     * The one signal here that a model did not write. Session titles and
     * summaries are themselves model output describing intent, so they cannot
     * witness completion; `committed` comes from the member's own git via
     * git-stat.cjs. It is what licenses a section to say something is built.
     */
    hasCommits: boolean;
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

    /**
     * A LANDED-WORK block, from commit metadata the server already holds.
     *
     * The evidence above is entirely model-written: session titles and
     * summaries describing what someone set out to do. Given only that, the
     * generator had nothing to ground `current_state` in except its own prior
     * prose, which is why the audit found a PRD confidently describing
     * unbuilt features and a "Requirements & scope" section that restated the
     * project's own name back at the reader.
     *
     * These few lines are the one part of the evidence produced by the
     * members' own git rather than by a model. No shas, no messages, no
     * paths — a count, a span, and how many people. That is enough to tell
     * "a year of work by four people" from "two sessions yesterday", which is
     * the distinction the document kept getting wrong.
     */
    const commitDates: string[] = [];
    for (const s of sessions) for (const c of s.commits ?? []) if (c.at) commitDates.push(c.at);
    commitDates.sort();
    const landed = commitDates.length
      ? [
          '',
          'LANDED WORK — from commit metadata, not from any summary:',
          `- ${commitDates.length} commit(s) recorded, between ${commitDates[0].slice(0, 10)} and ` +
            `${commitDates[commitDates.length - 1].slice(0, 10)}.`,
          `- ${kept.filter((x) => x.committed).length} of the ${kept.length} sessions above landed a commit.`,
          '- Only work backed by a commit here may be described as built. Everything else is',
          '  intent: say planned, in progress, or not verified.',
        ]
      : [
          '',
          'LANDED WORK — none recorded. No commit metadata has been synced for this project,',
          'so nothing below can be described as implemented, verified or shipped.',
        ];

    return {
      lines: [header, ...lines, ...landed],
      // Excerpt candidates rank by significance, citations keep recency order.
      sessionIds: [...kept]
        .sort((a, b) => significance(b) - significance(a))
        .map((s) => s.sessionId),
      owners,
      memberCount: memberIds.size,
      hasCommits: kept.some((s) => s.committed === true),
    };
  }
}
