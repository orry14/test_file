'use strict';

// Strips credentials out of text before it can leave this machine.
//
// Only reachable when an org has switched on full-detail sharing
// (sync.shareFullDetail). Prompt text is where secrets actually live — people
// paste API keys into Claude, quote connection strings, and hand over tokens to
// debug an auth problem — so shipping that text without a filter would put those
// values in Postgres, in every backup and in logs.
//
// This is a safety net, not a guarantee. It catches the shapes credentials
// actually take (recognisable prefixes, key=value pairs, bearer headers, URL
// userinfo, PEM blocks, long high-entropy tokens), and it deliberately errs
// toward over-redaction: a mangled sentence in a report costs nothing, a leaked
// key costs a lot. Anything unrecognisable still gets through, which is exactly
// why the org toggle defaults to off.

const MASK = '[redacted]';

/**
 * Ordered most-specific first: a bearer header should be caught as a header
 * rather than as a bare token, so the surrounding text survives.
 */
const PATTERNS = [
  // Vendor keys with a recognisable prefix. Anchored on the prefix, so a short
  // real key is caught and an ordinary word is not.
  /\b(?:sk|pk|rk|ak)-[A-Za-z0-9_-]{12,}/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bey[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}/g, // JWT
  // Authorization headers, in either quoting style.
  /\b(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  // key=value and "key": "value" — the assignment is kept, the value is not.
  /\b([A-Za-z0-9_.-]*(?:secret|token|passwd|password|apikey|api_key|access_key|private_key|client_secret|auth)[A-Za-z0-9_.-]*)("?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|`[^`]*`|[^\s,;)}\]]+)/gi,
  // Credentials embedded in a URL's userinfo, and connection strings.
  /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi,
  // Whole PEM blocks — the header alone is not enough, the body is the secret.
  /-----BEGIN[^-]{0,40}PRIVATE KEY-----[\s\S]*?-----END[^-]{0,40}PRIVATE KEY-----/g,
];

/** Long, high-entropy, no vowels or separators — the shape of a raw secret. */
function looksLikeSecret(token) {
  if (token.length < 32) return false;
  if (!/^[A-Za-z0-9+/_=-]+$/.test(token)) return false;
  const letters = token.replace(/[^a-zA-Z]/g, '');
  // A long base64-ish run with almost no vowels is not prose.
  const vowelRatio = letters.length
    ? (letters.match(/[aeiou]/gi) || []).length / letters.length
    : 0;
  const hasDigit = /[0-9]/.test(token);
  return vowelRatio < 0.2 && hasDigit;
}

/**
 * Redact `text`. Returns the cleaned string; never throws, and returns '' for
 * anything that is not a string so a caller cannot accidentally forward an
 * object's default stringification.
 */
function redact(text) {
  if (typeof text !== 'string' || text === '') return '';
  let out = text;

  for (const re of PATTERNS) {
    out = out.replace(re, (match, ...groups) => {
      // The key=value and URL-userinfo patterns keep their leading capture so
      // the report can still say WHAT was configured, just not to what.
      if (typeof groups[0] === 'string' && groups[0] && match.startsWith(groups[0])) {
        const sep = typeof groups[1] === 'string' ? groups[1] : '';
        return groups[0].endsWith('://') ? `${groups[0]}${MASK}@` : `${groups[0]}${sep}${MASK}`;
      }
      return MASK;
    });
  }

  // Catch-all for tokens with no recognisable prefix.
  out = out.replace(/[A-Za-z0-9+/_=-]{32,}/g, (t) => (looksLikeSecret(t) ? MASK : t));
  return out;
}

module.exports = { redact, looksLikeSecret, MASK };
