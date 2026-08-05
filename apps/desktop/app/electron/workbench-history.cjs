/**
 * A member's own Claude Code history — sessions and one session's conversation.
 *
 * This reads through the OFFICIAL Agent SDK (`listSessions` / `getSessionMessages`),
 * which the docs point at for exactly this job: "Use them to build custom session
 * pickers, cleanup logic, or transcript viewers." That beats parsing the JSONL
 * ourselves on every count — the vendor owns the on-disk format, so a format
 * change is their problem rather than a silent breakage here, and we get titles,
 * git branch and `parent_tool_use_id` (which is what lets subagent work nest
 * under the Task that spawned it) without inventing any of it.
 *
 * NOTE ON AUTH: these are local file readers. They make no model calls and need
 * no credentials, so using them says nothing about how a RUN is authenticated —
 * that still goes through the member's own `claude` binary on their own
 * subscription (see workbench.cjs).
 *
 * Bounded by paging: a session can be enormous (Claude Code stores images as
 * base64 inside the transcript), so we walk forward a page at a time and keep
 * only the tail. Memory is capped regardless of session size.
 */

const sdk = require('@anthropic-ai/claude-agent-sdk');

/** One page of messages requested at a time. */
const PAGE = 500;
/** Messages retained after paging — the tail is what a reader wants. */
const MAX_MESSAGES = 1200;
/** Hard stop so a pathological session cannot page forever. */
const MAX_PAGES = 200;
/** Assistant/user text longer than this is trimmed for display. */
const MAX_TEXT = 20000;
/** A tool result is a preview until the reader expands it. */
const MAX_RESULT = 4000;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim();
}

function thinkingOf(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'thinking' && typeof b.thinking === 'string')
    .map((b) => b.thinking)
    .join('')
    .trim();
}

/**
 * Claude Code records its own machinery as USER lines: a slash command, that
 * command's stdout, the caveat it prepends, injected reminders, background-task
 * notices. Rendered naively they read as things the member typed — a member
 * "saying" `<command-name>/compact</command-name>` is nonsense, and it buries
 * the words they actually wrote. So each is recognised and given its own shape.
 *
 * Measured across 60 recent transcripts: 32 slash commands, 30 stdout blocks,
 * 30 caveats, 38 task notifications.
 */
const CMD_NAME_RE = /<command-name>([\s\S]*?)<\/command-name>/;
const CMD_ARGS_RE = /<command-args>([\s\S]*?)<\/command-args>/;
const CMD_MSG_RE = /<command-message>([\s\S]*?)<\/command-message>/;
const STDOUT_RE = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/;
const STDERR_RE = /<local-command-stderr>([\s\S]*?)<\/local-command-stderr>/;
const TASK_NOTE_RE = /<task-notification>[\s\S]*?<\/task-notification>/;
/** Noise the member never wrote and cannot act on — removed outright. */
const STRIP_RE =
  /<local-command-caveat>[\s\S]*?<\/local-command-caveat>|<system-reminder>[\s\S]*?<\/system-reminder>/g;

/**
 * Classify one user line. Returns a turn, or null when it carries nothing a
 * reader needs. Exported for tests: this is where a transcript stops leaking
 * the tool's own bookkeeping into the member's voice.
 */
function classifyUserText(raw) {
  const text = String(raw || '').replace(STRIP_RE, '').trim();
  if (!text) return null;

  const name = text.match(CMD_NAME_RE);
  if (name) {
    const args = (text.match(CMD_ARGS_RE) || [])[1] || '';
    const msg = (text.match(CMD_MSG_RE) || [])[1] || '';
    return {
      role: 'command',
      name: name[1].trim(),
      args: args.trim(),
      label: msg.trim(),
      output: '',
      isError: false,
    };
  }

  const out = text.match(STDOUT_RE);
  const err = text.match(STDERR_RE);
  if (out || err) {
    return {
      role: 'commandOutput',
      text: ((out || err)[1] || '').trim().slice(0, MAX_RESULT),
      isError: Boolean(err),
    };
  }

  if (TASK_NOTE_RE.test(text)) return { role: 'note', text: 'Background task finished' };

  return { role: 'user', text: text.slice(0, MAX_TEXT), ts: null };
}

function resultTextOf(block) {
  const c = block.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c
    .map((b) => (b && b.type === 'text' ? b.text : ''))
    .join('')
    .trim();
}

/**
 * A readable title for a session.
 *
 * `summary` is "custom title, else auto-summary, else FIRST PROMPT" — and the
 * last of those is not a title. A raw prompt arrives with newlines, pasted
 * stack traces and file paths, so the list ends up showing "why this ❌
 * Undefined symbols for architecture arm64 ┌─ Sym…" where Claude Code's own
 * picker shows a phrase.
 *
 * We cannot borrow its phrasing: those auto-titles are not on disk anywhere
 * (no `summary` lines in any transcript, and ~/.claude/sessions holds only
 * live processes). `customTitle` IS readable and IS returned, so it is
 * preferred; everything else is a first prompt tidied into one line, which is
 * honest about being the opening words rather than a summary.
 */
// The opening text, untruncated — `titleOf` cuts at 60 chars for display, and
// a namer given only the cut version writes a name for half a sentence.
function seedOf(s) {
  return String(s.summary || s.firstPrompt || '').replace(/\s+/g, ' ').trim().slice(0, 350);
}

function titleOf(s) {
  if (s.customTitle) return s.customTitle;
  const raw = String(s.summary || s.firstPrompt || '').replace(/\s+/g, ' ').trim();
  if (!raw) return 'Untitled session';
  if (raw.length <= 60) return raw;
  // Cut at a word so a title never ends mid-word.
  const cut = raw.slice(0, 60);
  const space = cut.lastIndexOf(' ');
  return `${(space > 30 ? cut.slice(0, space) : cut).trim()}…`;
}

/** Sessions for one project directory — the app's own `/resume` picker. */
async function sessions(dir, limit = 40) {
  if (!dir) return [];
  // includeProgrammatic: false is what /resume itself shows — without it the
  // list drowns in this app's own story/title generation runs (measured: 194
  // of 196 rows were our scratch sdk-cli sessions).
  const rows = await sdk.listSessions({ dir, limit, includeProgrammatic: false });
  return rows.map((s) => ({
    id: s.sessionId,
    title: titleOf(s),
    renamed: Boolean(s.customTitle),
    seed: seedOf(s),
    lastTs: s.lastModified ? new Date(s.lastModified).toISOString() : null,
    createdAt: s.createdAt ? new Date(s.createdAt).toISOString() : null,
    branch: s.gitBranch || null,
    tag: s.tag || null,
    cwd: s.cwd || null,
  }));
}

/** Recent sessions across every project — the grouped sidebar reads this. */
async function allSessions(limit = 400) {
  const rows = await sdk.listSessions({ limit, includeProgrammatic: false });
  return rows
    .filter((s) => s.cwd)
    .map((s) => ({
      id: s.sessionId,
      title: titleOf(s),
      renamed: Boolean(s.customTitle),
      seed: seedOf(s),
      lastTs: s.lastModified ? new Date(s.lastModified).toISOString() : null,
      branch: s.gitBranch || null,
      cwd: s.cwd,
    }));
}

/**
 * Walk to the end of a session, keeping only the last MAX_MESSAGES.
 *
 * NO `dir` IS PASSED, deliberately. It looks like a free optimisation — we know
 * which project the session belongs to — but the transcript FILE lives under
 * the encoded path Claude was launched from, which is not always the cwd the
 * session reports. A session started in a git worktree and resumed from the
 * repo root (or the reverse) is stored under the other one, and a `dir` that
 * guesses wrong returns an EMPTY transcript rather than an error: the session
 * opens to a blank pane and nothing says why.
 *
 * Measured across 10 real sessions: 10/10 load with no dir, 9/10 with it.
 * Omitting it makes the SDK search every project, which is what correctness
 * costs here.
 */
async function tailMessages(sessionId) {
  const kept = [];
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const batch = await sdk.getSessionMessages(sessionId, {
      limit: PAGE,
      offset,
    });
    if (!batch || batch.length === 0) break;
    kept.push(...batch);
    if (kept.length > MAX_MESSAGES) kept.splice(0, kept.length - MAX_MESSAGES);
    if (batch.length < PAGE) break;
    offset += batch.length;
  }
  return kept;
}

/**
 * One session as renderable turns.
 *
 * Everything is SHOWN, not filtered: a tool result is attached to the call that
 * produced it, and a subagent's conversation nests under the Task that spawned
 * it (via `parent_tool_use_id`). Nothing is dropped for being machine output —
 * it is placed where it belongs so the reader can collapse it, which is the
 * difference between hiding information and organising it.
 */
async function transcript(sessionId) {
  if (!sessionId) return { error: 'No session selected.' };
  let msgs;
  try {
    msgs = await tailMessages(sessionId);
  } catch (e) {
    return { error: `Could not open that session (${e?.message || e}).` };
  }
  return { turns: buildTurns(msgs) };
}

/**
 * The pure half: SessionMessage[] -> renderable turns. Separated from the fetch
 * so the placement rules (results onto their call, subagents under their Task)
 * are testable without the SDK or a real transcript on disk.
 */
function buildTurns(msgs) {
  if (!msgs || !msgs.length) return [];

  const turns = [];
  const toolById = new Map(); // tool_use_id -> tool entry (for results + subagents)

  for (const m of msgs) {
    const payload = m.message || {};
    const content = payload.content;

    // A subagent message: nest it under the Task tool call that spawned it,
    // instead of interleaving it with the member's own conversation.
    if (m.parent_tool_use_id) {
      const parent = toolById.get(m.parent_tool_use_id);
      if (parent) {
        const text = textOf(content);
        if (text) {
          parent.subTurns.push({ role: m.type, text: text.slice(0, MAX_TEXT) });
        }
      }
      continue;
    }

    if (m.type === 'user') {
      // Tool results arrive as user messages. They belong to their tool call,
      // not to the member — attaching them keeps the transcript honest AND
      // keeps the member's voice their own.
      const results = Array.isArray(content) ? content.filter((b) => b?.type === 'tool_result') : [];
      if (results.length) {
        for (const r of results) {
          const tool = toolById.get(r.tool_use_id);
          if (!tool) continue;
          tool.result = {
            text: resultTextOf(r).slice(0, MAX_RESULT),
            isError: Boolean(r.is_error),
          };
        }
        // A message that is only tool results has nothing else to show.
        const rest = textOf(content);
        if (!rest) continue;
      }
      const turn = classifyUserText(textOf(content));
      if (!turn) continue;
      // A command's own stdout belongs to the command above it, not to a line
      // of its own — that is how it reads in the terminal.
      if (turn.role === 'commandOutput') {
        const prev = turns[turns.length - 1];
        if (prev && prev.role === 'command' && !prev.output) {
          prev.output = turn.text;
          prev.isError = turn.isError;
          continue;
        }
      }
      turns.push(turn);
      continue;
    }

    if (m.type === 'assistant') {
      const text = textOf(content);
      const thinking = thinkingOf(content);
      const tools = [];
      if (Array.isArray(content)) {
        for (const b of content) {
          if (!b || b.type !== 'tool_use') continue;
          const entry = {
            id: b.id,
            name: b.name || 'tool',
            target:
              (b.input && (b.input.file_path || b.input.command || b.input.pattern || b.input.path)) ||
              '',
            input: b.input && typeof b.input === 'object' ? b.input : {},
            result: null,
            subTurns: [],
          };
          tools.push(entry);
          if (b.id) toolById.set(b.id, entry);
        }
      }
      if (!text && !thinking && tools.length === 0) continue;
      turns.push({
        role: 'assistant',
        text: text.slice(0, MAX_TEXT),
        thinking: thinking ? thinking.slice(0, MAX_TEXT) : '',
        tools,
        ts: null,
      });
    }
  }

  return turns;
}

/** Give a session a human title — the SDK's own `/rename`. */
async function rename(sessionId, title) {
  if (!sessionId || !title || !title.trim()) return { ok: false };
  try {
    await sdk.renameSession(sessionId, title.trim());
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  }
}

module.exports = {
  titleOf,
  sessions,
  allSessions,
  transcript,
  buildTurns,
  classifyUserText,
  rename,
  MAX_MESSAGES,
  PAGE,
};
