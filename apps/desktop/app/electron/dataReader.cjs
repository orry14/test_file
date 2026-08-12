'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { costOf, displayName } = require('./pricing.cjs');

// Primary/default transcript store — kept for backward-compat exports and as the
// fallback root when a file can't be matched to a more specific root.
const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');

// Unique marker in the throwaway working-dir basename that story-gen.cjs runs
// the member's own Claude from when generating a Progress Story. Claude Code
// encodes the cwd into the transcript's project-dir name (slashes → dashes), so
// this alphanumeric token survives intact as a substring of every such file's
// path. Those runs are the tracker's OWN overhead (generating a summary), NOT
// the member's work — excluding them here keeps story generation invisible to
// the sessions/tokens/activity metrics. story-gen.cjs imports this so the
// producer and the filter can never drift.
const STORY_SCRATCH_MARKER = 'ropeteamStoryScratch';

// Claude Code doesn't always write to ~/.claude/projects. It honors
// CLAUDE_CONFIG_DIR, and when it runs inside a sandboxed macOS app the home dir
// is redirected into ~/Library/Containers/<bundle>/Data. A reader hard-coded to
// os.homedir() misses those, which shows up as "connected but no activity" for
// teammates who drive Claude from the desktop app instead of the terminal.
// resolveProjectDirs() collects every existing candidate root so all of them
// get scanned.
function resolveProjectDirs() {
  const roots = [];
  const seen = new Set();
  const add = (dir) => {
    if (!dir) return;
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      return; // doesn't exist / not accessible
    }
    if (seen.has(real)) return;
    seen.add(real);
    roots.push(real);
  };

  // 1. Explicit override wins first.
  if (process.env.CLAUDE_CONFIG_DIR) {
    add(path.join(process.env.CLAUDE_CONFIG_DIR, 'projects'));
  }
  // 2. Default home store.
  add(PROJECTS_DIR);
  // 3. Sandboxed macOS app containers: ~/Library/Containers/<bundle>/Data/.claude/projects
  const containers = path.join(os.homedir(), 'Library', 'Containers');
  let entries = [];
  try {
    entries = fs.readdirSync(containers, { withFileTypes: true });
  } catch {
    entries = [];
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    add(path.join(containers, e.name, 'Data', '.claude', 'projects'));
  }

  return roots.length ? roots : [PROJECTS_DIR];
}

// ---- Claude Cowork (local-agent-mode) ----
// Cowork is a SEPARATE product from Claude Code, but under the hood it RUNS
// Claude Code: each Cowork session stores a nested `.claude/projects` tree — a
// standard Claude Code layout (main transcript + subagents, same JSONL usage
// schema) — under ~/Library/Application Support/Claude/local-agent-mode-sessions.
// So rather than special-casing Cowork, we DISCOVER those nested project roots
// and feed them through the exact same pipeline as ~/.claude/projects: main/
// subagent detection, parent-folding, project labels and cost all work for free.
// (The sibling audit.jsonl lives outside `.claude/projects`, so it's never seen.)
const COWORK_SEGMENTS = ['Library', 'Application Support', 'Claude', 'local-agent-mode-sessions'];

function coworkBaseDirs() {
  const bases = [path.join(os.homedir(), ...COWORK_SEGMENTS)];
  const containers = path.join(os.homedir(), 'Library', 'Containers');
  let entries = [];
  try { entries = fs.readdirSync(containers, { withFileTypes: true }); } catch { entries = []; }
  for (const e of entries) {
    if (e.isDirectory()) bases.push(path.join(containers, e.name, 'Data', ...COWORK_SEGMENTS));
  }
  return bases;
}

// Walk each Cowork base dir and collect every nested `.claude/projects` root.
// We stop descending once we find one (the Claude Code layout below it is scanned
// by listJsonlFiles), which also keeps this from walking the deep transcript tree.
function resolveCoworkDirs() {
  const roots = [];
  const seen = new Set();
  const walk = (dir, depth) => {
    if (depth > 8) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (e.name === 'projects' && path.basename(dir) === '.claude') {
        let real;
        try { real = fs.realpathSync(full); } catch { continue; }
        if (!seen.has(real)) { seen.add(real); roots.push(real); }
      } else {
        walk(full, depth + 1);
      }
    }
  };
  for (const base of coworkBaseDirs()) walk(base, 0);
  return roots;
}

// Roots active for the current read pass. Refreshed at the start of each
// readAll()/readAllUsage()/hasClaudeCodeData() so a newly-appeared container,
// Cowork session, or env change is picked up without a restart. rootForPath()
// maps a transcript back to the root it came from so the relative-path helpers
// stay correct. COWORK_ROOTS tracks which roots are Cowork so sessions from them
// can be tagged source:'cowork'.
let ACTIVE_ROOTS = [PROJECTS_DIR];
let COWORK_ROOTS = new Set();

function refreshRoots() {
  const codeRoots = resolveProjectDirs();
  const coworkRoots = resolveCoworkDirs();
  COWORK_ROOTS = new Set(coworkRoots);
  ACTIVE_ROOTS = [...codeRoots, ...coworkRoots];
  return ACTIVE_ROOTS;
}

function rootForPath(filePath) {
  for (const root of ACTIVE_ROOTS) {
    const rel = path.relative(root, filePath);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) return root;
  }
  return PROJECTS_DIR;
}

// Injection markers: user-role entries that are NOT human prompts (skill/system
// injections, reminders, command wrappers). These must not start a subtask.
const INJECTION_MARKERS = [
  'Base directory for this skill',
  '<system-reminder>',
  '<command-name>',
  '<command-message>',
  '<local-command',
  'Caveat: The messages below',
  'The user opened the file',
  'This session is being continued',
  '<task-notification>',
];

function listJsonlFiles(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listJsonlFiles(full));
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

/**
 * A linked worktree belongs to the repo above it.
 *
 * Claude Code puts them under `<repo>/.claude/worktrees/<slug>`, so the slug is
 * a throwaway name for work really happening in that repo. Pure string work —
 * no filesystem access.
 */
function collapseWorktree(dir) {
  return dir.replace(/\/\.claude\/worktrees\/[^/]+.*$/, '');
}

/**
 * The repo a directory belongs to, by walking up to the nearest `.git`.
 *
 * Memoized per directory: a machine has tens of working directories and
 * thousands of transcripts, so resolving per transcript would be the expensive
 * mistake. `existsSync` only — no `git` subprocess, because a packaged Electron
 * app may have no git on PATH and a call that blocks on an unmounted volume
 * would stall the whole read.
 */
/**
 * The repo's own name for itself. A clone's folder name is whatever the member
 * typed — measured live: mentorsite-api on one machine was mentor-api on
 * another, and one product was split across twelve date-stamped copies. The
 * manifest name is the same string in every clone, so it is the cross-machine
 * identity — deterministic, local, no git, no model. Template defaults are
 * refused: two apps scaffolded as "my-app" must not merge.
 */
const GENERIC_MANIFEST = new Set([
  'app', 'api', 'web', 'ui', 'src', 'my-app', 'my-project', 'test', 'demo',
  'example', 'template', 'starter', 'client', 'server', 'frontend', 'backend',
  'website', 'sample', 'project', 'root', 'main', 'workspace', 'monorepo',
]);
const manifestNameCache = new Map();
function readSmall(file) {
  if (!fs.existsSync(file) || fs.statSync(file).size >= 262144) return null;
  return fs.readFileSync(file, 'utf8');
}
// Not every repo is Node: composer/pyproject/go.mod/Cargo carry the same
// self-name for PHP, Python, Go and Rust. First manifest present wins.
function extractManifestName(root) {
  const json = (file, key) => {
    const raw = readSmall(path.join(root, file));
    if (!raw) return null;
    const v = JSON.parse(raw)[key];
    return typeof v === 'string' ? v.trim() : null;
  };
  const toml = (file) => {
    const raw = readSmall(path.join(root, file));
    const m = raw && raw.match(/^\s*name\s*=\s*["']([^"']+)["']/m);
    return m ? m[1].trim() : null;
  };
  const readers = [
    () => json('package.json', 'name'),
    () => json('composer.json', 'name'),
    () => toml('pyproject.toml'),
    () => {
      const raw = readSmall(path.join(root, 'go.mod'));
      const m = raw && raw.match(/^module\s+(\S+)/m);
      if (!m) return null;
      // A module path's tail can be a major-version marker, not a name.
      const segs = m[1].split('/');
      while (segs.length > 1 && /^v\d+$/.test(segs[segs.length - 1])) segs.pop();
      return segs[segs.length - 1];
    },
    () => toml('Cargo.toml'),
  ];
  for (const read of readers) {
    try {
      const raw = read();
      if (raw) return raw.includes('/') ? raw.split('/').pop() : raw;
    } catch {
      // One unreadable manifest must not hide the next one.
    }
  }
  return null;
}
function manifestNameOf(root) {
  if (manifestNameCache.has(root)) return manifestNameCache.get(root);
  let name = null;
  try {
    name = extractManifestName(root);
  } catch {
    name = null;
  }
  if (name && (GENERIC_MANIFEST.has(name.toLowerCase()) || name.length > 60)) name = null;
  manifestNameCache.set(root, name);
  return name;
}

const repoRootCache = new Map();
function repoRootOf(dir) {
  if (repoRootCache.has(dir)) return repoRootCache.get(dir);
  let cur = dir;
  let found = null;
  for (let i = 0; i < 40 && cur && cur !== '/' && cur !== '.'; i++) {
    try {
      if (fs.existsSync(path.join(cur, '.git'))) { found = cur; break; }
    } catch {
      break;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  repoRootCache.set(dir, found);
  return found;
}

/**
 * The project a transcript belongs to.
 *
 * Two things the working directory alone gets wrong.
 *
 * Claude Code's own project directory name encodes the cwd with every `/`
 * rewritten as `-`, which is lossy — that is why the old code turned
 * "ropeteam-api" into "api" and "learn-admin-ui" into "ui". The transcript
 * records its real `cwd`, so read that.
 *
 * But the cwd's own basename is not the project either, and using it was the
 * more dangerous bug of the two: everyone who runs Claude Code from a
 * subdirectory reports the subdirectory. Measured on one real machine, `app`
 * became a single "project" spanning ELEVEN unrelated repos and 434 sessions.
 * Wrongly MERGING projects has no visible symptom — it quietly suppresses
 * genuine single-owner risk, where wrongly splitting at least shows up as a
 * strange card somebody can question.
 *
 * So collapse a worktree to its repo, walk up to the repo root, and take the
 * nearest manifest name on the way — a monorepo's apps each carry their own
 * (ropeteam-api, ropeteam-ui, …), so they no longer collapse into the single
 * name at the repo root. Fall back to the directory name only when the work is
 * not in a repo at all — HR notes, content, a one-off script — where the folder
 * name really is the best answer.
 */
function nearestManifestName(dir, root) {
  let cur = dir;
  for (let i = 0; i < 40; i += 1) {
    const name = manifestNameOf(cur);
    if (name) return name;
    if (cur === root) return null;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
  return null;
}

// An 8-digit tail is only a date stamp if it reads as one — either yyyymmdd or
// ddmmyyyy. data-12345678 and report-99999999 are NOT dates and must not strip.
function isDateish(tok) {
  const d = tok.replace(/[-_.]/g, '');
  if (d.length !== 8) return false;
  const y1 = +d.slice(0, 4);
  if (y1 >= 1990 && y1 <= 2099 && +d.slice(4, 6) >= 1 && +d.slice(4, 6) <= 12 && +d.slice(6, 8) >= 1 && +d.slice(6, 8) <= 31) return true;
  const y2 = +d.slice(4, 8);
  if (y2 >= 1990 && y2 <= 2099 && +d.slice(2, 4) >= 1 && +d.slice(2, 4) <= 12 && +d.slice(0, 2) >= 1 && +d.slice(0, 2) <= 31) return true;
  return false;
}

// A date-stamped copy of a repo is the same project as its stem: one product
// showed up as twelve folders — companion-app-29072026-v1, companion-app-10082026.
// When the manifest cannot name it (a loose copy with no .git, or no manifest),
// strip a trailing REAL date (and a -vN that trails it) so the copies collapse.
// A -vN with no date, or any non-date digit run, is left alone — merging distinct
// repos has no visible symptom, so it stays conservative: learn-admin-ui,
// hiring-2026, service-v2 and data-12345678 all survive untouched.
function stripStamp(name) {
  if (!name) return name;
  const s = String(name);
  const m = s.match(/^(.*?)[-_ ](\d{8}|\d{4}[-_.]\d{2}[-_.]\d{2}|\d{2}[-_.]\d{2}[-_.]\d{4})(?:[-_ ]v\d+)?$/i);
  if (!m || !isDateish(m[2])) return s;
  return m[1] || s;
}

function projectNameFromDir(rawDir, fallbackLabel) {
  const dir = collapseWorktree(String(rawDir).replace(/\\+/g, '/').replace(/\/+$/, ''));
  if (!dir) return fallbackLabel;
  const root = repoRootOf(dir);
  const base = root
    ? nearestManifestName(dir, root) || stripStamp(root.split('/').pop())
    : stripStamp(dir.split('/').pop());
  return base || fallbackLabel;
}

function projectNameFromContent(content, fallbackLabel) {
  const m = content.match(/"cwd"\s*:\s*"([^"]+)"/);
  return m ? projectNameFromDir(m[1], fallbackLabel) : fallbackLabel;
}

function projectLabelFromPath(filePath) {
  // The first segment under the projects root is the encoded project dir,
  // even for nested subagent/workflow transcripts.
  const rel = path.relative(rootForPath(filePath), filePath);
  const segs = rel.split(path.sep);
  const encoded = segs[0] || '';
  const cleaned = encoded.replace(/^-/, '');
  const parts = cleaned.split('-');
  const label = parts[parts.length - 1] || encoded;
  let kind = 'main';
  if (rel.includes(`${path.sep}workflows${path.sep}`)) kind = 'workflow';
  else if (rel.includes(`${path.sep}subagents${path.sep}`)) kind = 'subagent';
  return { label, kind };
}

// Agent transcripts live under <project>/<parentSessionId>/subagents/… —
// resolve the parent so agent runs fold into their session (like Claude Code's recents).
function parentSessionIdFromPath(filePath) {
  const rel = path.relative(rootForPath(filePath), filePath);
  const segs = rel.split(path.sep);
  const i = segs.indexOf('subagents');
  if (i >= 2) return segs[i - 1];
  return null;
}

// Pull human-readable text out of a user message's content.
function userText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const texts = content
      .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text);
    return texts.join('\n');
  }
  return '';
}

function hasToolResult(content) {
  return Array.isArray(content) && content.some((b) => b && b.type === 'tool_result');
}

// Cowork prepends an <uploaded_files>…</uploaded_files> block (file attachments)
// to the human prompt. It's not typed text — it just makes session titles read
// "<uploaded_files> <file><file_path>…". Strip it so the title falls to the
// actual prompt ("can you implement …"), and so word/char counts reflect what
// the human really typed.
function cleanPromptText(s) {
  if (!s) return '';
  return s
    .replace(/<uploaded_files>[\s\S]*?<\/uploaded_files>/g, ' ') // paired block
    .replace(/<\/?uploaded_files>/g, ' ') // stray/truncated tag
    .replace(/\s+/g, ' ')
    .trim();
}

function isInjection(text) {
  const head = text.slice(0, 80);
  return INJECTION_MARKERS.some((m) => head.includes(m));
}

// Decide whether a user entry is a genuine human prompt (a subtask boundary).
function isHumanPrompt(obj) {
  if (obj.isSidechain) return false; // subagent-internal
  const msg = obj.message;
  if (!msg || typeof msg !== 'object') return false;
  const c = msg.content;
  if (hasToolResult(c)) return false;
  const text = userText(c).trim();
  if (!text) return false;
  if (isInjection(text)) return false;
  return true;
}

// `sessionId` rides on every record so the aggregate and trail builders can
// exclude a session the member marked private. Without it they only see a
// project and a timestamp, and a private session's spend and project name end
// up in the payload no matter what the sessions array says.
function normalizeUsage(obj, projectLabel, sessionId) {
  const msg = obj.message;
  if (!msg || typeof msg !== 'object' || !msg.usage) return null;
  const model = msg.model;
  if (!model || model === '<synthetic>') return null;
  const u = msg.usage;
  const cc = u.cache_creation || {};
  const rec = {
    requestId: obj.requestId || null,
    timestamp: obj.timestamp || null,
    sessionId: sessionId || null,
    model,
    modelName: displayName(model),
    project: projectLabel,
    input: u.input_tokens || 0,
    output: u.output_tokens || 0,
    cacheWrite5m: cc.ephemeral_5m_input_tokens || 0,
    cacheWrite1h: cc.ephemeral_1h_input_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
  };
  if (!rec.cacheWrite5m && !rec.cacheWrite1h && u.cache_creation_input_tokens) {
    rec.cacheWrite5m = u.cache_creation_input_tokens;
  }
  rec.totalTokens = rec.input + rec.output + rec.cacheWrite5m + rec.cacheWrite1h + rec.cacheRead;
  rec.cost = costOf(rec);
  return rec;
}

// Summarize what Claude DID in an assistant turn: tools used, files touched,
// commands run. This powers per-step explainability in the timeline.
//
// `closure` (optional, session-scoped) accumulates the raw evidence that a
// session LANDED its work rather than trailing off — the two facts a transcript
// records but the per-subtask `actions` throws away: whether the final to-do
// list came out fully checked, and whether a commit was made. signals.cjs turns
// this observation into the `closureRate` verdict; here we only observe.
//
// `files` (optional, session-scoped) keeps the full ABSOLUTE paths, edits and
// reads apart — the per-subtask actions.files reduces to basenames and caps at
// 10, which cannot say what part of a repo the work touched. Local until sync,
// which reduces to repo-relative and only ships them for an opted-in org.
function collectActions(actions, content, seenBlocks, closure, files) {
  if (!Array.isArray(content)) return;
  for (const b of content) {
    if (!b || b.type !== 'tool_use') continue;
    // Each tool call is counted once, by its own id — the caller now feeds us
    // every line of a response, and a replayed line must not double-count.
    if (seenBlocks && b.id) {
      if (seenBlocks.has(b.id)) continue;
      seenBlocks.add(b.id);
    }
    let name = String(b.name || 'tool');
    if (name.startsWith('mcp__')) name = name.split('__').pop();
    actions.tools[name] = (actions.tools[name] || 0) + 1;
    const inp = b.input || {};
    if (closure) {
      // Blocks arrive in chronological order, so the LAST TodoWrite we see is the
      // session's final to-do state — last write wins. A list that ends fully
      // completed is the strongest honest signal that the work was finished.
      if (name === 'TodoWrite' && Array.isArray(inp.todos)) {
        closure.finalTodos = {
          total: inp.todos.length,
          completed: inp.todos.filter((td) => td && td.status === 'completed').length,
        };
      }
      // A commit is a developer explicitly landing the work. Reads the RAW
      // command (cmds holds the human description, which rarely says "git commit").
      if (name === 'Bash' && inp.command && /\bgit\s+commit\b/.test(String(inp.command))) {
        closure.committed = true;
      }
    }
    if (inp.file_path && actions.files.size < 10) {
      actions.files.add(String(inp.file_path).split('/').pop());
    }
    if (files && (inp.file_path || inp.notebook_path)) {
      const p = String(inp.file_path || inp.notebook_path);
      if (
        (name === 'Edit' || name === 'Write' || name === 'MultiEdit' || name === 'NotebookEdit') &&
        files.edited.size < 200
      ) {
        files.edited.add(p);
      } else if (name === 'Read' && files.read.size < 100) {
        files.read.add(p);
      }
    }
    const desc = inp.description || (inp.command ? String(inp.command).slice(0, 60) : null);
    if ((name === 'Bash' || name === 'BashOutput') && desc && actions.cmds.length < 8) {
      actions.cmds.push(String(desc).slice(0, 70));
    }
    // Build detection reads the RAW command (cmds holds the human description,
    // which never contains "vite build" etc.) — powers build screenshots.
    if (name === 'Bash' && inp.command && actions.builds.length < 3) {
      const m = String(inp.command).match(/\b(vite build|npm run (?:build|dev)|yarn (?:build|dev)|pnpm (?:build|dev)|electron-builder|next (?:build|dev)|webpack|tsc -b|cargo build|xcodebuild)\b/i);
      if (m) actions.builds.push(m[1]);
    }
    if ((name === 'Task' || name === 'Agent' || name === 'Workflow') && inp.description && actions.agents.length < 6) {
      actions.agents.push(String(inp.description).slice(0, 70));
    }
    // WHICH skill and WHICH subagent — not just that one ran. The tool counter
    // above says "a Skill fired", which cannot distinguish /code-review from
    // /dataviz; the climb ladder's top floor turns on exactly that difference.
    if (name === 'Skill' && inp.skill && actions.skills.length < 8) {
      actions.skills.push(String(inp.skill).slice(0, 40));
    }
    if ((name === 'Task' || name === 'Agent') && inp.subagent_type && actions.subagents.length < 8) {
      actions.subagents.push(String(inp.subagent_type).slice(0, 40));
    }
  }
}

function newActions() {
  return { tools: {}, files: new Set(), cmds: [], agents: [], builds: [], skills: [], subagents: [] };
}

function serializeActions(a) {
  return {
    tools: a.tools,
    files: [...a.files],
    cmds: a.cmds,
    agents: a.agents,
    builds: a.builds,
    skills: a.skills,
    subagents: a.subagents,
  };
}

function truncate(s, n) {
  if (!s) return '';
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length > n ? clean.slice(0, n - 1) + '…' : clean;
}

// Split a session's chronological work into "sittings" — continuous working
// periods separated by a real break (default gap ≥ 90 min). A developer who
// works 3h, stops, and resumes the next day produces two sittings, even inside
// one Claude Code session file. Each sitting keeps its own ordered steps so the
// UI can show a verbose account of what was done in that sitting.
const SITTING_GAP_MS = 90 * 60 * 1000;

function computeSittings(subtasks) {
  const withTs = subtasks
    .filter((s) => s.ts && s.requests > 0)
    .sort((a, b) => (a.ts || '').localeCompare(b.ts || ''));
  const sittings = [];
  let cur = null;
  for (const st of withTs) {
    const startMs = new Date(st.ts).getTime();
    if (!cur || startMs - cur._lastMs > SITTING_GAP_MS) {
      cur = { startTs: st.ts, endTs: st.lastTs || st.ts, cost: 0, tokens: 0, requests: 0, inputWords: 0, inputChars: 0, prompts: 0, steps: [], tokenTrail: [], _lastMs: 0, _n: 0, _firstLabel: st.label };
      sittings.push(cur);
    }
    cur.cost += st.cost;
    cur.tokens += st.tokens;
    cur.requests += st.requests;
    cur.endTs = st.lastTs || st.ts;
    cur._lastMs = new Date(st.lastTs || st.ts).getTime();
    cur._n += 1;
    cur.inputWords += st.inputWords || 0;
    cur.inputChars += st.inputChars || 0;
    if (st.inputWords != null) cur.prompts += 1;
    // Slim, UNCAPPED series for charting consumption over the sitting:
    // every step's tokens with a short label, so chart tooltips can say
    // what a spike actually was.
    cur.tokenTrail.push({ t: st.ts, e: st.lastTs || st.ts, tok: st.tokens, cost: st.cost, label: st.label.slice(0, 90) });
    // Rolling window of the LAST 30 steps — a live session must always show its
    // newest prompts; keeping the first 30 would freeze long sessions in the past.
    cur.steps.push({
      label: st.label,
      ts: st.ts,
      lastTs: st.lastTs || st.ts,
      cost: st.cost,
      tokens: st.tokens,
      requests: st.requests,
      inputWords: st.inputWords || 0,
      actions: st._actions ? serializeActions(st._actions) : null,
    });
    if (cur.steps.length > 30) cur.steps.shift();
  }
  for (const s of sittings) {
    s.stepCount = s._n;
    s.overview = s._firstLabel || ''; // first prompt = what this sitting set out to do
    delete s._lastMs;
    delete s._n;
    delete s._firstLabel;
  }
  // newest sitting first
  sittings.sort((a, b) => (b.startTs || '').localeCompare(a.startTs || ''));
  return sittings;
}

// Build the meaningful-subtask list for a session.
function finalizeSubtasks(subtasks, sessionCost) {
  const withUsage = subtasks.filter((s) => s.requests > 0);
  withUsage.sort((a, b) => b.cost - a.cost);
  // "Meaningful" = at least 2% of the session's cost, or top 3, capped at 12.
  const threshold = Math.max(0.01, sessionCost * 0.02);
  const kept = [];
  for (let i = 0; i < withUsage.length; i++) {
    const s = withUsage[i];
    if (i < 3 || s.cost >= threshold) kept.push(s);
    if (kept.length >= 12) break;
  }
  for (const k of kept) {
    if (k._actions) { k.actions = serializeActions(k._actions); delete k._actions; }
  }
  return kept;
}

// Collapse records older than 45 days into (bucket, project, model).
const RAW_RECORD_DAYS = 45;        // generous cover for today/week/month
const QUARTER_DAYS = 95;
function bucketStartLocal(ms, sizeMs) {
  const d = new Date(ms);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return midnight + Math.floor((ms - midnight) / sizeMs) * sizeMs;
}
function compressOldRecords(records, nowMs) {
  const rawFrom = nowMs - RAW_RECORD_DAYS * 86400e3;
  const quarterFrom = nowMs - QUARTER_DAYS * 86400e3;
  const kept = [];
  const buckets = new Map();
  for (const r of records) {
    const ts = Date.parse(r.timestamp || '');
    if (!Number.isFinite(ts) || ts >= rawFrom) { kept.push(r); continue; }
    const size = ts >= quarterFrom ? 12 * 3600e3 : 24 * 3600e3;
    const start = bucketStartLocal(ts, size);
    const key = `${start}|${r.project}|${r.modelName}`;
    let b = buckets.get(key);
    if (!b) {
      b = { timestamp: new Date(start).toISOString(), project: r.project, modelName: r.modelName,
        sessionId: r.sessionId, cost: 0, input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0,
        cacheRead: 0, totalTokens: 0, requests: 0 };
      buckets.set(key, b);
    }
    b.cost += r.cost; b.input += r.input; b.output += r.output;
    b.cacheWrite5m += r.cacheWrite5m; b.cacheWrite1h += r.cacheWrite1h;
    b.cacheRead += r.cacheRead; b.totalTokens += r.totalTokens; b.requests += 1;
  }
  for (const b of buckets.values()) kept.push(b);
  return kept;
}

// Stream lines; a transcript can exceed Node's max string size.
const READ_CHUNK = 1 << 20;      // 1MB
const MAX_LINE_BYTES = 512 * 1024;
const LINE_EDGE = 96 * 1024;     // keep this much of each end of a huge line

function forEachLine(file, onLine) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return false;
  }
  const buf = Buffer.allocUnsafe(READ_CHUNK);
  // StringDecoder: a chunk boundary must not split a character.
  const decoder = new StringDecoder('utf8');
  let head = '';        // start of the line in progress
  let tail = '';        // rolling end of it, once it is oversized
  let len = 0;          // bytes seen for the line in progress
  const flush = () => {
    const line = len > MAX_LINE_BYTES ? head + tail : head;
    head = ''; tail = ''; len = 0;
    if (line.trim()) onLine(line, len > MAX_LINE_BYTES);
  };
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, READ_CHUNK, null)) > 0) {
      const text = decoder.write(buf.subarray(0, n));
      let start = 0;
      for (;;) {
        const nl = text.indexOf('\n', start);
        const piece = nl === -1 ? text.slice(start) : text.slice(start, nl);
        len += piece.length;
        if (head.length < LINE_EDGE) head += piece.slice(0, LINE_EDGE - head.length);
        if (len > MAX_LINE_BYTES) {
          tail = (tail + piece).slice(-LINE_EDGE);
        }
        if (nl === -1) break;
        flush();
        start = nl + 1;
      }
    }
    const rest = decoder.end();
    if (rest) {
      len += rest.length;
      if (head.length < LINE_EDGE) head += rest.slice(0, LINE_EDGE - head.length);
      if (len > MAX_LINE_BYTES) tail = (tail + rest).slice(-LINE_EDGE);
    }
    flush();
  } finally {
    try { fs.closeSync(fd); } catch { /* already gone */ }
  }
  return true;
}

// Pull usage out of a line too big to parse (base64 images).
function salvageLine(text) {
  const pick = (re) => { const m = text.match(re); return m ? m[1] : null; };
  const type = pick(/"type"\s*:\s*"([^"]+)"/);
  if (!type) return null;
  const usage = text.match(/"usage"\s*:\s*(\{[^{}]*\})/);
  const out = {
    type,
    timestamp: pick(/"timestamp"\s*:\s*"([^"]+)"/),
    requestId: pick(/"requestId"\s*:\s*"([^"]+)"/),
    cwd: pick(/"cwd"\s*:\s*"([^"]+)"/),
  };
  if (usage) {
    try {
      out.message = { usage: JSON.parse(usage[1]), model: pick(/"model"\s*:\s*"([^"]+)"/), content: [] };
    } catch { /* leave it out rather than guess */ }
  }
  return out;
}

// Per-file parse cache, keyed on (mtime, size).
const _fileCache = new Map(); // file -> { mtimeMs, size, parsed }

/**
 * Ceiling on cached SOURCE bytes, not entries — 10,000 small transcripts and
 * 500 huge ones are very different amounts of memory.
 *
 * The cache is what makes a tick cheap, but it also retains the parse of every
 * file for the life of the process, and on a big enough tree that is the thing
 * that runs the worker out of heap. Past this budget, files still parse and
 * still count — they just are not remembered, so the scan gets slower instead of
 * dying. Survival beats speed: a slow app is usable, a crash-looping one is not.
 */
const MAX_CACHED_SOURCE_BYTES = 12_000_000_000;
let _cachedBytes = 0;
let _warnedCacheFull = false;
let _cacheFullNote = '';

// Yield the cache before the heap runs out, whatever the limit is.
const v8 = require('v8');
const { StringDecoder } = require('string_decoder');
function heapPressure() {
  try {
    const { used_heap_size: used, heap_size_limit: limit } = v8.getHeapStatistics();
    return limit > 0 ? used / limit : 0;
  } catch {
    return 0;
  }
}
// Stop growing the cache well before the ceiling; a scan still needs room to
// build its result and serialize it home.
const CACHE_STOP_AT = 0.5;
// Past this the cache is the problem, not a help — drop it and finish the scan.
const CACHE_PANIC_AT = 0.7;

// requestIds/tool_use ids do span files, so a cached parse can collide.
function claimsSeenIds(parsed, seen, seenBlocks) {
  for (const r of parsed.requestIds) if (seen.has(r)) return true;
  for (const b of parsed.blockIds) if (seenBlocks.has(b)) return true;
  return false;
}

/** Register a reused parse's ids so LATER files dedup against it correctly. */
function absorbIds(parsed, seen, seenBlocks) {
  for (const r of parsed.requestIds) seen.add(r);
  for (const b of parsed.blockIds) seenBlocks.add(b);
}

// One file's contribution. seen/seenBlocks are the caller's global dedup.
function parseSessionFile(file, source, seen, seenBlocks) {
  const fileRecords = [];
  const fileInputs = [];
  // Every id this file CLAIMS — including within-file repeats, which never reach
  // fileRecords but do enter the dedup set. Reusing a cached parse has to be
  // able to ask "did an earlier file already take any of these?".
  const requestIds = [];
  const blockIds = [];
  // collectActions writes straight into the shared set; wrap it so the ids this
  // file consumed are recorded too, without changing its contract.
  const blockSink = {
    has: (id) => seenBlocks.has(id),
    add: (id) => { seenBlocks.add(id); blockIds.push(id); },
  };
    // Never count the app's own story-generation runs (see STORY_SCRATCH_MARKER):
    // they'd otherwise show up as phantom sessions/tokens/activity for the member.
    if (file.includes(STORY_SCRATCH_MARKER)) return null;
    const { label: pathLabel, kind: agentKind } = projectLabelFromPath(file);
    // Project name comes from the first cwd, so a head sample is enough.
    let headSample = '';

    // The real project name is the working directory's basename, and the
    // transcript carries it — but `project` used to be bound from the encoded
    // directory name above, before the file was even read. That encoding writes
    // both `/` and `-` as `-`, so keeping the last token turned ropeteam-api
    // into "api", learn-admin-ui into "ui", and merged every *-app repo into one
    // bucket. Pre-scan for the first cwd so everything downstream — usage
    // records, the projects rollup, the orphan-fold key, the session row — gets
    // the real name instead of a guess.
    let project = pathLabel;

    const sessionId = path.basename(file).replace(/\.jsonl$/, '');
    let aiTitle = null;
    let customTitle = null;
    let description = null;
    let seedText = null;
    let cwd = null;
    let firstTs = null;
    let lastTs = null;
    let cost = 0;
    let tokens = 0;
    let requests = 0;
    const models = {};
    const subtasks = [];
    // Session-scoped closure evidence (see collectActions). Not per-subtask:
    // finalizeSubtasks keeps only the ~12 costliest subtasks, and the subtask
    // that actually closed the work is often a cheap one that would be dropped.
    const closure = { finalTodos: null, committed: false };
    const sessionFiles = { edited: new Set(), read: new Set() };
    let current = null; // current subtask being accumulated

    const startSubtask = (label, ts) => {
      current = { label: truncate(label, 150), cost: 0, tokens: 0, requests: 0, output: 0, cacheRead: 0, ts, _actions: newActions() };
      subtasks.push(current);
    };

    const ok = forEachLine(file, (line, oversized) => {
      if (headSample.length < 65536) headSample += line.slice(0, 4096) + '\n';
      let obj;
      if (oversized) {
        // A base64 image line. Salvage the usage rather than lose the spend.
        obj = salvageLine(line);
        if (!obj) return;
      } else {
        try {
          obj = JSON.parse(line);
        } catch {
          return;
        }
      }
      const t = obj.type;

      if (!cwd && obj.cwd) cwd = obj.cwd; // real working dir → project display name

      if (t === 'ai-title' && obj.aiTitle) aiTitle = obj.aiTitle;
      else if (t === 'custom-title' && obj.customTitle) customTitle = obj.customTitle;

      if (t === 'user' && !seedText && obj.message) {
        const raw = cleanPromptText(userText(obj.message.content));
        if (raw) seedText = raw.slice(0, 600);
      }

      if (t === 'user' && isHumanPrompt(obj)) {
        const text = cleanPromptText(userText(obj.message.content));
        if (!description) description = text;
        startSubtask(text, obj.timestamp || null);
        // The developer's own words typed INTO Claude Code — the human-input
        // counterpart to AI token output. Counted before truncation.
        const chars = text.length;
        const words = text.split(/\s+/).filter(Boolean).length;
        current.inputChars = chars;
        current.inputWords = words;
        if (agentKind === 'main' && obj.timestamp) fileInputs.push({ timestamp: obj.timestamp, chars, words, project, sessionId });
        return;
      }

      if (t === 'assistant') {
        const rec = normalizeUsage(obj, project, sessionId);
        if (!rec) return;

        // USAGE is deduped by requestId — Claude Code repeats the same `usage`
        // object on every line of one response, and counting it twice would
        // inflate the bill. ACTIONS are not: those lines carry DIFFERENT
        // tool_use blocks, so skipping the whole record threw away every tool
        // call after the first line of each response — 71% of them, including
        // most Bash and Edit calls, and every Skill invocation. Split the two:
        // count usage once, collect actions from every line, and let the block's
        // own id keep a genuinely replayed line from double-counting.
        const dupRequest = Boolean(rec.requestId) && seen.has(rec.requestId);
        if (rec.requestId) { seen.add(rec.requestId); requestIds.push(rec.requestId); }

        if (!current) startSubtask('(session start / tooling)', rec.timestamp);
        collectActions(
          current._actions,
          obj.message && obj.message.content,
          blockSink,
          closure,
          sessionFiles,
        );

        if (dupRequest) return; // usage already counted for this request
        fileRecords.push(rec);

        current.cost += rec.cost;
        current.tokens += rec.totalTokens;
        current.output += rec.output;
        current.cacheRead += rec.cacheRead;
        current.requests += 1;
        if (rec.timestamp) current.lastTs = rec.timestamp;

        cost += rec.cost;
        tokens += rec.totalTokens;
        requests += 1;
        const mn = rec.modelName;
        (models[mn] ||= { name: mn, cost: 0, tokens: 0, requests: 0 });
        models[mn].cost += rec.cost;
        models[mn].tokens += rec.totalTokens;
        models[mn].requests += 1;

        if (rec.timestamp) {
          if (!firstTs || rec.timestamp < firstTs) firstTs = rec.timestamp;
          if (!lastTs || rec.timestamp > lastTs) lastTs = rec.timestamp;
        }
      }
    });

    if (!ok) return null; // unreadable — same as the old readFileSync catch
    // The head sample can miss a cwd pushed past its 64KB window; the full-scan
    // `cwd` above never does, so prefer it and fall back to the sample only when
    // the file carried no cwd at all.
    project = cwd ? projectNameFromDir(cwd, pathLabel) : projectNameFromContent(headSample, pathLabel);
    for (const r of fileRecords) r.project = project;
    for (const i of fileInputs) i.project = project;

    if (requests === 0) {
      // No usage means no session, but the typed words still count.
      return { session: null, records: fileRecords, inputs: fileInputs, requestIds, blockIds };
    }

    let title = customTitle || aiTitle;
    const needsTitle = !title;
    // A title the member typed is theirs and is never rewritten. One Claude
    // Code produced is a guess from the opening prompt, so a long sitting may
    // outgrow it — the titler is allowed to replace that.
    const titleIsOurs = !customTitle;
    if (!title) {
      const kindLabel = agentKind === 'workflow' ? 'Workflow agent' : agentKind === 'subagent' ? 'Subagent' : 'Session';
      // First substantive line: skip markdown headers, delimiters, and stubs.
      const substantive = (seedText || description || '')
        .split('\n')
        .map((l) => l.replace(/^[=#\-*>\s]+|[=\s]+$/g, '').trim())
        .find((l) => l.split(/\s+/).length >= 4);
      if (description) title = truncate(description, 60);
      else if (substantive) title = truncate(substantive, 60);
      else title = `${kindLabel} · ${project}`;
    }
    const humanSubs = subtasks.filter((st) => st.inputWords != null);
    const inputWords = humanSubs.reduce((a, st) => a + (st.inputWords || 0), 0);
    const inputChars = humanSubs.reduce((a, st) => a + (st.inputChars || 0), 0);
    const prompts = humanSubs.length;
    const session = {
      id: sessionId,
      source, // 'code' | 'cowork' — for future UI differentiation; merged for now
      inputWords,
      inputChars,
      prompts,
      project,
      projectName: project, // alias — kept so the 12 `projectName || project` readers stay valid
      projectPath: cwd || null,
      agentKind,
      parentId: agentKind === 'main' ? null : parentSessionIdFromPath(file),
      needsTitle,
      titleIsOurs,
      seedText: seedText ? seedText.slice(0, 400) : null,
      title,
      description: truncate(description || '', 320),
      firstTs,
      lastTs,
      cost,
      tokens,
      requests,
      models: Object.values(models).sort((a, b) => b.cost - a.cost),
      // Raw evidence that this session landed its work; signals.cjs judges it.
      closure,
      // Session-wide file sets, absolute paths, edits and reads apart —
      // reduced and gated at sync time, never shipped as-is.
      files: { edited: [...sessionFiles.edited], read: [...sessionFiles.read] },
      sittings: computeSittings(subtasks), // computed before finalize (reads _actions)
      subtasks: finalizeSubtasks(subtasks, cost),
    };
  // Compress before caching: the cache is what persists.
  return {
    session,
    records: compressOldRecords(fileRecords, Date.now()),
    inputs: fileInputs,
    requestIds,
    blockIds,
  };
}

// Read everything once: flat usage records (dashboard) + clustered sessions (feed).
//
// Incremental: each file's parse is cached against its (mtime, size), so a tick
// re-parses only what actually changed. Transcripts are append-only, so a
// changed file is one the member is working in right now — a handful, not 5,612.
function readAll() {
  // Claude Code roots + discovered Cowork project roots, each file tagged with
  // its source. Cowork roots ARE Claude Code layouts, so they parse identically.
  const files = refreshRoots().flatMap((root) =>
    listJsonlFiles(root).map((file) => ({ file, source: COWORK_ROOTS.has(root) ? 'cowork' : 'code' })),
  );
  const seen = new Set();       // requestIds whose USAGE has been counted
  const seenBlocks = new Set(); // tool_use block ids whose ACTION has been counted
  const records = [];
  const sessions = [];
  const inputs = []; // human keyboard input: one entry per typed prompt (main sessions)

  const live = new Set();
  for (const { file, source } of files) {
    live.add(file);
    let st = null;
    try { st = fs.statSync(file); } catch { /* vanished mid-scan */ }

    const hit = st && _fileCache.get(file);
    let parsed;
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      parsed = hit.parsed;
      // Cached parse deduped only against itself; recheck against live sets.
      if (parsed && claimsSeenIds(parsed, seen, seenBlocks)) {
        parsed = parseSessionFile(file, source, seen, seenBlocks);
      } else if (parsed) {
        absorbIds(parsed, seen, seenBlocks);
      }
    } else {
      parsed = parseSessionFile(file, source, seen, seenBlocks);
      const pressure = _fileCache.size % 64 === 0 ? heapPressure() : 0;
      if (pressure > CACHE_PANIC_AT) {
        // Better a slow scan than a dead worker. Everything already parsed in
        // THIS pass still counts; only the memory of it goes.
        _fileCache.clear();
        _cachedBytes = 0;
        _warnedCacheFull = true;
        _cacheFullNote = `dropped the scan cache at ${Math.round(pressure * 100)}% heap — scans will be slower here`;
      } else if (st && pressure <= CACHE_STOP_AT && _cachedBytes + st.size <= MAX_CACHED_SOURCE_BYTES) {
        _fileCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, parsed });
        _cachedBytes += st.size;
      } else if (st && !_warnedCacheFull) {
        _warnedCacheFull = true;
        _cacheFullNote = 'scan cache full — older files re-read each pass';
      }
    }
    if (!parsed) continue;

    for (const r of parsed.records) records.push(r);
    for (const i of parsed.inputs) inputs.push(i);
    if (!parsed.session) continue; // typed words counted above; no session to fold
    // The fold mutates sessions, so never hand it a cached object.
    sessions.push({ ...parsed.session, agentRuns: undefined, agentCost: undefined, agentTokens: undefined });
  }
  // Forget files that are gone.
  if (_fileCache.size > live.size) {
    for (const [key, val] of [..._fileCache.entries()]) {
      if (!live.has(key)) { _cachedBytes -= val.size; _fileCache.delete(key); }
    }
  }


  records.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));

  // ---- Fold agent/workflow runs into their parent session ----
  // Mirrors Claude Code's recents (agents are internal to a session). The
  // parent absorbs their tokens/cost; each run stays visible as a nested item.
  const byId = new Map(sessions.map((s2) => [s2.id, s2]));
  // Fallback parent: the newest 'main' session per project. Agent/workflow runs
  // whose exact parent session isn't present (e.g. it lived under a different
  // project path, or a session was resumed under a new id) fold here instead of
  // cluttering the project as standalone fragments.
  const newestMainByProject = {};
  for (const s2 of sessions) {
    if (s2.agentKind !== 'main') continue;
    const cur = newestMainByProject[s2.project];
    if (!cur || (s2.lastTs || '') > (cur.lastTs || '')) newestMainByProject[s2.project] = s2;
  }
  const topLevel = [];
  for (const s2 of sessions) {
    let parent = s2.parentId ? byId.get(s2.parentId) : null;
    if (!parent && s2.agentKind !== 'main') parent = newestMainByProject[s2.project] || null;
    if (!parent || parent === s2) {
      s2.agentRuns = s2.agentRuns || [];
      s2.agentCost = s2.agentCost || 0;
      s2.agentTokens = s2.agentTokens || 0;
      topLevel.push(s2);
      continue;
    }
    parent.agentRuns = parent.agentRuns || [];
    parent.agentRuns.push({
      id: s2.id,
      kind: s2.agentKind,
      title: s2.title,
      needsTitle: s2.needsTitle,
      seedText: s2.seedText,
      cost: s2.cost,
      tokens: s2.tokens,
      requests: s2.requests,
      firstTs: s2.firstTs,
      lastTs: s2.lastTs,
    });
    parent.agentCost = (parent.agentCost || 0) + s2.cost;
    parent.agentTokens = (parent.agentTokens || 0) + s2.tokens;
    parent.cost += s2.cost;
    parent.tokens += s2.tokens;
    parent.requests += s2.requests;
    if (s2.lastTs && (!parent.lastTs || s2.lastTs > parent.lastTs)) parent.lastTs = s2.lastTs;
    // Agent runs edit files too. Replace, never push — the parent is a shallow
    // clone, so mutating the nested arrays would compound in the cache.
    if (s2.files && (s2.files.edited.length || s2.files.read.length)) {
      const pf = parent.files || { edited: [], read: [] };
      const merge = (a, b, cap) => {
        const set = new Set(a);
        for (const p of b) { if (set.size >= cap) break; set.add(p); }
        return [...set];
      };
      parent.files = {
        edited: merge(pf.edited, s2.files.edited, 200),
        read: merge(pf.read, s2.files.read, 100),
      };
    }
  }
  for (const s2 of topLevel) {
    if (s2.agentRuns.length) s2.agentRuns.sort((a, b) => b.cost - a.cost);
  }
  topLevel.sort((a, b) => (b.lastTs || '').localeCompare(a.lastTs || ''));
  inputs.sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));
  return { records, sessions: topLevel, inputs };
}


// Cached readAll — the hot path (usage refresh + tray tick, every few seconds).
// Without this the whole tree was re-read and re-parsed on every tick, burning
// CPU/RAM even when nothing changed. Now an unchanged tree returns the previous
// result after only a metadata scan; a full parse runs solely when a file
// actually changed, was added, or was removed.
/**
 * Kept as the name every caller already uses. There is no second cache behind it
 * any more: readAll is incremental now, so a tick that changes nothing costs a
 * stat per file and no parsing at all — measured at 166ms against a 9.5s cold
 * scan on a 2.4GB tree.
 *
 * The old result-level cache paired a `scanSignature()` walk with a full
 * re-parse whenever ANY byte moved, which for someone actively working meant
 * re-parsing 5,612 files on most 30s ticks. It also retained a second copy of
 * the assembled result for no benefit now that the per-file cache exists.
 */
function readAllCached() {
  return readAll();
}

// Backwards-compatible flat reader (used by the dashboard test script).
function readAllUsage() {
  return readAll().records;
}

// Whether Claude Code has EVER written a transcript on this machine — distinct
// from "no activity today." A member with zero session files has almost
// certainly never run Claude Code here (wrong device, or it's not installed),
// which is a different, more specific problem than just being quiet today.
function hasClaudeCodeData() {
  // refreshRoots() now includes Cowork project roots, so a Cowork-only user
  // (no ~/.claude/projects) still counts as "detected".
  return refreshRoots().some((root) => listJsonlFiles(root).length > 0);
}

module.exports = { cacheNote: () => _cacheFullNote, projectNameFromContent, projectLabelFromPath, collapseWorktree, repoRootOf, readAll, readAllCached, readAllUsage, hasClaudeCodeData, PROJECTS_DIR, STORY_SCRATCH_MARKER, resolveProjectDirs, resolveCoworkDirs, forEachLine, isInjection };
