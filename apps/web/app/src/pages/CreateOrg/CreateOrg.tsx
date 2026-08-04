import React, { useEffect, useRef, useState } from 'react';
import { BrandMark } from '@components/BrandMark';
import { Navigate } from 'react-router-dom';
import { ArrowRight, Building2, Check, Loader2, X } from 'lucide-react';
import { orgsApi, ApiError } from '@services/api';
import { loadStoredToken, saveActiveOrg, saveOrgToken } from '@services/authStorage';

/** Client twin of the API's normalizeSlug (orgs.types.ts) — keeps the preview honest. */
const slugify = (raw: string): string =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[\s_.]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');

/** UI text per the API's `reason` codes (invalid | reserved | taken). */
const REASON_TEXT: Record<string, string> = {
  invalid: 'handles are 2–40 lowercase letters, numbers and hyphens',
  reserved: 'that handle is reserved — pick another name',
  taken: 'already taken — pick another name',
};

type SlugCheck =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'available' }
  | { state: 'unavailable'; message: string };

const pageWash: React.CSSProperties = {
  background: 'var(--bg, #0f0f0f)',
};

/**
 * Org creation — the step between "who are you" (OTP → identity token) and
 * "where are you acting" (org token). Reachable with just the identity token:
 * POST /api/orgs answers with the first org token, which replaces it.
 */
export const CreateOrg: React.FC = () => {
  const [name, setName] = useState('');
  const [check, setCheck] = useState<SlugCheck>({ state: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Belt and braces: this page must confirm with the server that the caller
  // really has no org. A stale local session routed one admin here — a click
  // away from creating a duplicate organization.
  const [hasOrgs, setHasOrgs] = useState<boolean | null>(null);
  useEffect(() => {
    orgsApi
      .myOrgs()
      .then((mine) => setHasOrgs(mine.length > 0))
      .catch(() => setHasOrgs(false));
  }, []);

  const slug = slugify(name);
  const slugRef = useRef(slug);
  slugRef.current = slug;

  // Debounced availability probe. Advisory only — creation is what actually
  // claims the handle, so a race just surfaces as a create error.
  useEffect(() => {
    if (!slug) {
      setCheck({ state: 'idle' });
      return;
    }
    setCheck({ state: 'checking' });
    const t = setTimeout(() => {
      orgsApi
        .slugAvailable(slug)
        .then((res) => {
          if (res.slug !== slugRef.current) return; // stale — the name moved on
          setCheck(
            res.available
              ? { state: 'available' }
              : {
                  state: 'unavailable',
                  message: REASON_TEXT[res.reason ?? ''] ?? res.message ?? 'not available',
                },
          );
        })
        .catch(() => {
          if (slug === slugRef.current) setCheck({ state: 'idle' });
        });
    }, 350);
    return () => clearTimeout(t);
  }, [slug]);

  // Needs the identity token from the OTP step — with none, back to login.
  if (!loadStoredToken()) return <Navigate to="/login" replace />;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Name your organization to continue.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await orgsApi.create(slug ? { name: trimmed, slug } : { name: trimmed });
      // POST /api/orgs answers with an ORG token — persist it and the org it
      // belongs to, then boot fresh under the new scope.
      saveOrgToken(res.accessToken);
      saveActiveOrg({
        orgId: res.org.id,
        slug: res.org.slug,
        name: res.org.name,
        role: res.membership.role,
      });
      window.location.assign('/');
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Could not create the organization. Try again.',
      );
      setBusy(false);
    }
  };

  if (hasOrgs) {
    return <Navigate to="/login" replace />;
  }

  return (
    <div className="grid min-h-screen place-items-center px-4 py-10" style={pageWash}>
      <div className="flex w-full max-w-[430px] flex-col gap-6">
        {/* Brand */}
        <div className="flex items-center gap-2.5">
          <BrandMark
            alt="Ropeteam"
            width={34}
            height={34}
            className="block rounded-[9px]"
          />
          <span className="text-[19px] font-semibold tracking-[-0.02em] text-text-primary">
            ropeteam
          </span>
        </div>

        {/* Card */}
        <div className="rounded-[15px] border border-white/10 bg-white/[0.03] p-8 shadow-[0_24px_60px_rgba(0,0,0,0.45)]">
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--accent,#ececec)]">
            Almost there
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-[-0.02em] text-text-primary">
            Create your organization.
          </h1>
          <p className="mt-2 text-sm leading-normal text-text-secondary">
            Your team&rsquo;s home in Ropeteam — you can invite people once it exists.
          </p>

          <form onSubmit={create} className="mt-6 space-y-3">
            <div>
              <label
                htmlFor="org-name"
                className="mb-3 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted"
              >
                Organization name
              </label>
              <div className="relative">
                <Building2
                  size={15}
                  className="pointer-events-none absolute left-[15px] top-1/2 -translate-y-1/2 text-text-muted"
                />
                <input
                  id="org-name"
                  type="text"
                  autoFocus
                  autoComplete="organization"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Acme Corp"
                  className="w-full rounded-xl border border-white/10 bg-white/5 py-[13px] pl-10 pr-3.5 text-sm text-text-primary placeholder-text-dim transition-[border-color] focus:border-[color-mix(in_oklab,var(--accent,#ececec)_55%,transparent)] focus:outline-none"
                />
              </div>
              {/* Live handle preview + availability */}
              {name.trim() && (
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <span className="text-text-muted">Handle:</span>
                  <span className="font-mono text-text-secondary">{slug || '—'}</span>
                  {check.state === 'checking' && (
                    <span className="flex items-center gap-1 text-text-muted">
                      <Loader2 size={12} className="animate-spin" /> checking…
                    </span>
                  )}
                  {check.state === 'available' && (
                    <span className="flex items-center gap-1 text-[var(--success,#57a773)]">
                      <Check size={12} /> available
                    </span>
                  )}
                  {check.state === 'unavailable' && (
                    <span className="flex items-center gap-1 text-[var(--belay,#e5484d)]">
                      <X size={12} /> {check.message}
                    </span>
                  )}
                </div>
              )}
            </div>

            {error && <p className="text-xs font-medium text-[var(--belay,#e5484d)]">{error}</p>}

            <button
              type="submit"
              disabled={busy || !name.trim() || check.state === 'unavailable'}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent,#ececec)] py-[13px] text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:opacity-60"
            >
              {busy ? 'Creating…' : 'Create organization'}
              <ArrowRight size={15} />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

export default CreateOrg;
