/**
 * The one way a member is named across every surface — the web UI and the
 * desktop derive names the same way, so this must stay byte-identical to
 * theirs. A stored name that isn't an email wins verbatim; otherwise the email
 * local part is prettified ("riswana.r.r-int@…" → "Riswana R R"), dropping the
 * "-int" employment tag. Returns '' when nothing is derivable, so each caller
 * keeps its own final fallback.
 */
export function displayNameFrom(name?: string | null, email?: string | null): string {
  const raw = (name ?? '').trim();
  if (raw && !raw.includes('@')) return raw;
  const source = (email ?? '').trim() || raw;
  if (!source.includes('@')) return '';
  return source
    .split('@')[0]
    .replace(/-int$/, '')
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}
