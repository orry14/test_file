// Members who never set a display name sync their email AS the name — derive
// something readable from it: "rajeesh.kr@…" → "Rajeesh Kr", dropping the
// "-int" employment tag. A real stored name always wins verbatim.

export const looksLikeEmail = (s: unknown): boolean => /\S+@\S+\.\S+/.test(String(s ?? ''));

export const nameFromEmail = (email: string): string => {
  const local = String(email).split('@')[0].replace(/-int$/, '');
  return local
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
};

// The one display-name rule: a real stored name wins verbatim; a missing or
// email-shaped one is derived from the email (or from the name itself).
export const displayNameOf = (name?: string | null, email?: string | null): string => {
  const trimmed = name?.trim() ?? '';
  if (trimmed && !trimmed.includes('@')) return trimmed;
  const source = email?.trim() || (trimmed.includes('@') ? trimmed : '');
  return source ? nameFromEmail(source) : trimmed;
};

// Name (big) + email (small) for a member card. Falls back to '?' when the
// record carries neither.
export function displayIdentity(dev: { name?: string | null; email?: string | null }): {
  name: string;
  email: string;
} {
  const raw = String(dev.name || '').trim();
  const email = dev.email || (looksLikeEmail(raw) ? raw : '');
  const name =
    raw && !raw.includes('@')
      ? raw
      : email || raw.includes('@')
        ? nameFromEmail(email || raw)
        : raw || '?';
  return { name, email };
}
