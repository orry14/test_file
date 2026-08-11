import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Check, ChevronDown, Loader2 } from 'lucide-react';
import { authApi, orgsApi, type ApiOrgSummary } from '@services/api';
import { loadActiveOrg, saveActiveOrg, saveOrgToken } from '@services/authStorage';

/** Dropdown surface — the translucent surface tint composited over the base so
 *  content behind the menu can't bleed through. */
const menuSurface: React.CSSProperties = {
  background:
    'linear-gradient(var(--surface, rgba(255,255,255,0.04)), var(--surface, rgba(255,255,255,0.04))), var(--bg, #0f0f0f)',
  borderColor: 'var(--border, rgba(255,255,255,0.1))',
  boxShadow: '0 16px 40px rgba(0,0,0,0.5)',
};

interface OrgSwitcherProps {
  /** The active org's logo (branding doc) — worn inside the chip. */
  logoDataUrl?: string | null;
  /** Brand fallback while the org list hasn't loaded (or the read failed). */
  fallbackName?: string | null;
}

/**
 * Global org scope switcher (TopBar) — the multi-tenant sibling of TeamSwitcher,
 * and the bar's ONLY org identity: the chip wears the active org's logo and
 * name, so the org reads as a client of Ropeteam rather than the product's own
 * brand (the left rail keeps the Ropeteam mark). Lists the caller's memberships
 * (GET /api/me/orgs); choosing another org mints a fresh org token via
 * /api/auth/switch-org and then does a FULL page reload: a fresh store cannot
 * leak one org's state into another.
 */
export const OrgSwitcher: React.FC<OrgSwitcherProps> = ({ logoDataUrl, fallbackName }) => {
  const [orgs, setOrgs] = useState<ApiOrgSummary[]>([]);
  const [open, setOpen] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeOrgId = loadActiveOrg()?.orgId ?? null;

  useEffect(() => {
    orgsApi
      .myOrgs()
      .then(setOrgs)
      .catch(() => {
        /* list unavailable — the chip just stays hidden */
      });
  }, []);

  // Close on outside click.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // List not loaded (or unavailable) — a plain wordmark, never an empty bar.
  if (orgs.length === 0) {
    return (
      <span className="shrink-0 text-[16px] font-semibold tracking-[-0.02em] text-text-primary">
        {logoDataUrl && (
          <img
            src={logoDataUrl}
            alt=""
            className="mr-2 inline-block h-[18px] w-[18px] shrink-0 rounded-[5px] align-[-3px]"
          />
        )}
        {fallbackName || 'ropeteam'}
        {!fallbackName && <span className="text-primary">.</span>}
      </span>
    );
  }

  const active = orgs.find((o) => o.orgId === activeOrgId) ?? orgs[0];
  const single = orgs.length === 1;

  const switchTo = async (org: ApiOrgSummary) => {
    if (org.orgId === active.orgId || switchingTo) return;
    setSwitchingTo(org.orgId);
    try {
      const res = await authApi.switchOrg(org.orgId);
      saveOrgToken(res.accessToken);
      saveActiveOrg({ orgId: res.orgId, slug: org.slug, name: org.name, role: res.role });
      window.location.assign('/');
    } catch {
      // Switch failed (network / membership revoked mid-flight) — stay put.
      setSwitchingTo(null);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => !single && setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={single ? `Organization: ${active.name}` : 'Switch organization'}
        className={clsx(
          'flex items-center gap-2 rounded-[99px] border border-white/10 bg-white/5 px-3 py-1.5 text-[12.5px] text-text-secondary transition-colors',
          !single && 'hover:bg-white/[0.09] hover:text-text-primary',
        )}
      >
        {(active.logoDataUrl ?? logoDataUrl) ? (
          <img
            src={active.logoDataUrl ?? logoDataUrl ?? undefined}
            alt=""
            className="h-[18px] w-[18px] shrink-0 rounded-[5px]"
          />
        ) : (
          <span
            aria-hidden="true"
            className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--accent,#ececec)]"
          />
        )}
        <span className="max-w-[180px] truncate text-[13.5px] font-semibold text-text-primary">
          {active.name}
        </span>
        {!single && (
          <ChevronDown size={13} className={clsx('transition-transform', open && 'rotate-180')} />
        )}
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 top-[calc(100%+8px)] z-50 w-64 rounded-xl border p-2"
          style={menuSurface}
        >
          <p className="px-3 pb-1.5 pt-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
            Your organizations
          </p>
          {orgs.map((org) => {
            const isActive = org.orgId === active.orgId;
            return (
              <button
                key={org.orgId}
                type="button"
                role="option"
                aria-selected={isActive}
                disabled={switchingTo !== null}
                onClick={() => switchTo(org)}
                className={clsx(
                  'flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left transition-colors disabled:opacity-60',
                  isActive
                    ? 'bg-[color-mix(in_oklab,var(--accent,#ececec)_14%,transparent)] text-[var(--accent,#ececec)]'
                    : 'hover:bg-white/5',
                )}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  {org.logoDataUrl ? (
                    <img
                      src={org.logoDataUrl}
                      alt=""
                      className="h-[22px] w-[22px] shrink-0 rounded-[6px]"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-[6px] bg-white/10 text-[11px] font-semibold text-text-secondary"
                    >
                      {org.name.charAt(0).toUpperCase()}
                    </span>
                  )}
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span
                      className={clsx(
                        'truncate text-sm font-medium',
                        isActive ? 'text-[var(--accent,#ececec)]' : 'text-text-primary',
                      )}
                    >
                      {org.name}
                    </span>
                    <span className="text-[11px] capitalize text-text-muted">{org.role}</span>
                  </span>
                </span>
                {isActive && <Check size={15} className="shrink-0" />}
                {switchingTo === org.orgId && <Loader2 size={15} className="shrink-0 animate-spin" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
