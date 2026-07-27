import React, { useEffect, useRef, useState } from 'react';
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

  return (
    <div className="napster-bg grid min-h-screen place-items-center px-4 py-10">
      <div className="w-full max-w-md">
        {/* Brand */}
        <div className="mb-8 flex items-center gap-2">
          <img src="/napster-n-mark.svg" alt="Napster" className="h-10 w-10" />
          <span className="n-h3 text-text-primary">Lead</span>
        </div>

        {/* Card */}
        <div className="glass-dropdown rounded-2xl p-6 md:p-8">
          <p className="eyebrow">Almost there</p>
          <h1 className="h-title mt-2 text-text-primary">
            Create your <span className="gradient-word">organization</span>.
          </h1>
          <p className="n-p3 mt-2 text-text-secondary">
            Your team&rsquo;s home in Lead — you can invite people once it exists.
          </p>

          <form onSubmit={create} className="mt-6 space-y-4">
            <div>
              <label htmlFor="org-name" className="n-label mb-2 block text-text-dim">
                Organization name
              </label>
              <div className="relative">
                <Building2
                  size={16}
                  className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-text-muted"
                />
                <input
                  id="org-name"
                  type="text"
                  autoFocus
                  autoComplete="organization"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Acme Corp"
                  className="w-full rounded-2xl border border-white/10 bg-white/5 py-3 pl-10 pr-4 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
                />
              </div>
              {/* Live handle preview + availability */}
              {name.trim() && (
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 n-label-regular">
                  <span className="text-text-muted">Handle:</span>
                  <span className="font-mono text-text-secondary">{slug || '—'}</span>
                  {check.state === 'checking' && (
                    <span className="flex items-center gap-1 text-text-muted">
                      <Loader2 size={12} className="animate-spin" /> checking…
                    </span>
                  )}
                  {check.state === 'available' && (
                    <span className="flex items-center gap-1 text-success">
                      <Check size={12} /> available
                    </span>
                  )}
                  {check.state === 'unavailable' && (
                    <span className="flex items-center gap-1 text-error">
                      <X size={12} /> {check.message}
                    </span>
                  )}
                </div>
              )}
            </div>

            {error && <p className="n-label-medium text-error">{error}</p>}

            <button
              type="submit"
              disabled={busy || !name.trim() || check.state === 'unavailable'}
              className="n-btn n-btn-primary n-btn-text w-full disabled:opacity-60"
            >
              {busy ? 'Creating…' : 'Create organization'}
              <ArrowRight size={16} className="ml-2" />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};

export default CreateOrg;
