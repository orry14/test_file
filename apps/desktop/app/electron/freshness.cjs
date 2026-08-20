'use strict';

/**
 * Is Ropeteam's project context newer than the reader's checkout?
 *
 * ── WHY THIS EXISTS ────────────────────────────────────────────────────────
 * Measured, not hypothetical: in the terminal Collab test a collaborator's
 * Claude was served a decision log describing work that was not in its
 * checkout, and had to notice the mismatch on its own. It did — but only
 * because it went and verified. Ropeteam knew both halves of that comparison
 * and said nothing.
 *
 * ── WHAT IS COMPARED, AND WHERE ────────────────────────────────────────────
 * Ropeteam already stores commit METADATA (sha, time, branch, normalized
 * remote) from members' synced sessions. The reader's git already knows which
 * commits their checkout contains. So the comparison is: "does this checkout
 * contain the newest commit Ropeteam has recorded for this project?" — one
 * boolean, computed on the reader's machine from data both sides already hold.
 *
 * NOTHING is uploaded to answer it. No diff, no file content, no path listing,
 * not even the local HEAD: the sha travels from Ropeteam to the machine, and
 * only the verdict is rendered into the tool's own reply.
 *
 * ── WHY THE REMOTE IS CHECKED FIRST ────────────────────────────────────────
 * A directory being a git repository does not make it THIS project. Reporting
 * "you are behind" after comparing against an unrelated checkout is worse than
 * saying nothing, so the recorded remote must match the local origin before any
 * verdict is given. Everything else reports UNKNOWN, which is a real answer.
 */

/** Compare origins ignoring the noise that does not change identity. */
function sameRemote(a, b) {
  if (!a || !b) return false;
  const norm = (u) =>
    String(u)
      .trim()
      .toLowerCase()
      .replace(/^git\+/, '')
      .replace(/^git@([^:]+):/, 'https://$1/')
      .replace(/^ssh:\/\/git@/, 'https://')
      .replace(/\.git$/, '')
      .replace(/\/+$/, '');
  return norm(a) === norm(b);
}

/**
 * @param {object}   input
 * @param {Array}    input.commits     newest-first commit metadata from Ropeteam
 * @param {string}   input.dir         the reader's checkout (never sent anywhere)
 * @param {object}   input.git         { localRepoIdentity, containsCommit }
 * @returns {{state:string, latest?:object, local?:object, reason?:string}}
 *   state: 'current' | 'behind' | 'unknown'
 */
async function assessFreshness({ commits, dir, git }) {
  const latest = (Array.isArray(commits) ? commits : []).find(
    (c) => c && typeof c.sha === 'string' && /^[0-9a-f]{40}$/.test(c.sha),
  );
  // Ropeteam has no commit for this project — nothing to compare against. Not
  // a failure: plenty of real projects sync work before any commit is recorded.
  if (!latest) return { state: 'unknown', reason: 'no-recorded-commits' };
  if (!dir) return { state: 'unknown', latest, reason: 'no-local-checkout' };

  const identity = await git.localRepoIdentity(dir);
  if (!identity || !identity.ok) return { state: 'unknown', latest, reason: 'not-a-repository' };
  // Identity gate — see the header. An unmatched repo yields UNKNOWN, never a
  // verdict. "We cannot tell which repository this is" and "this is a different
  // repository" are separate facts, and reporting the second when only the
  // first is known sends the reader looking for a mismatch that may not exist.
  if (!identity.remote || !latest.remote) {
    return { state: 'unknown', latest, local: identity, reason: 'unknown-remote' };
  }
  if (!sameRemote(identity.remote, latest.remote)) {
    return { state: 'unknown', latest, local: identity, reason: 'different-repository' };
  }

  const contains = await git.containsCommit(dir, latest.sha);
  if (contains === null) return { state: 'unknown', latest, local: identity, reason: 'git-unavailable' };
  return { state: contains ? 'current' : 'behind', latest, local: identity };
}

/** The lines a tool prints. Plain sentences: the reader is a model, not a UI. */
function renderFreshness(f, contextUpdatedAt) {
  const out = [];
  const when = contextUpdatedAt ? String(contextUpdatedAt).slice(0, 10) : null;
  out.push(`Context freshness: Ropeteam's record was last updated ${when || 'at an unknown date'}.`);

  if (f.state === 'unknown' && f.reason === 'no-recorded-commits') {
    out.push(
      'Ropeteam has no commit recorded for this project, so it cannot tell whether your ' +
        'checkout is up to date. Treat the context as possibly newer or older than your code.',
    );
  } else if (f.latest) {
    const at = f.latest.at ? ` (${String(f.latest.at).slice(0, 10)})` : '';
    // The branch is server-supplied commit metadata that ends up in a model's
    // tool output, so it is sanitised the way the change tools defang the same
    // field: git refs are already restricted (no spaces/control chars), but
    // strip anything outside a conservative allowlist so a hostile ref can
    // never smuggle a frame delimiter or reminder tag into this line.
    const safeBranch = f.latest.branch
      ? String(f.latest.branch).replace(/[^\w.\-/]/g, '').slice(0, 80)
      : '';
    const br = safeBranch ? ` on ${safeBranch}` : '';
    out.push(`Newest commit Ropeteam has recorded: ${f.latest.sha.slice(0, 8)}${at}${br}.`);

    if (f.state === 'behind') {
      out.push(
        'YOUR CHECKOUT DOES NOT CONTAIN THAT COMMIT — the context you are reading is newer ' +
          'than your working copy. Decisions below may describe code you do not have yet. ' +
          'Pull before relying on them, and do not conclude that something is unimplemented ' +
          'merely because you cannot find it.',
      );
    } else if (f.state === 'current') {
      out.push('Your checkout contains that commit, so it is at least as new as this context.');
    } else {
      const why = {
        'no-local-checkout': 'this tool was not run from a checkout',
        'not-a-repository': 'the working directory is not a git repository',
        'different-repository': "the working directory's origin does not match this project's",
        'unknown-remote':
          'neither this project nor the working directory records an origin to compare',
        'git-unavailable': 'git could not answer',
      }[f.reason] || 'the comparison could not be made';
      out.push(`Freshness against your checkout is UNKNOWN — ${why}.`);
    }
  }

  out.push('Ropeteam stores commit metadata only; it never uploads or stores source code.');
  return out.join(' ');
}

module.exports = { assessFreshness, renderFreshness, sameRemote };
