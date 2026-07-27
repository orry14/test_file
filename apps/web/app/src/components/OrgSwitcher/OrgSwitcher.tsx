import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Building2, Check, ChevronDown, Loader2 } from 'lucide-react';
import { authApi, orgsApi, type ApiOrgSummary } from '@services/api';
import { loadActiveOrg, saveActiveOrg, saveOrgToken } from '@services/authStorage';

/**
 * Global org scope switcher (TopBar) — the multi-tenant sibling of TeamSwitcher.
 * Lists the caller's memberships (GET /api/me/orgs); choosing another org mints
 * a fresh org token via /api/auth/switch-org and then does a FULL page reload:
 * a fresh store cannot leak one org's state into another.
 */
export const OrgSwitcher: React.FC = () => {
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

  if (orgs.length === 0) return null;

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
          'flex h-9 items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3.5 text-text-secondary transition-colors',
          !single && 'hover:bg-white/10 hover:text-text-primary',
        )}
      >
        <Building2 size={15} />
        <span className="max-w-[140px] truncate n-p3-medium text-text-primary">{active.name}</span>
        {!single && (
          <ChevronDown size={14} className={clsx('transition-transform', open && 'rotate-180')} />
        )}
      </button>

      {open && (
        <div
          role="listbox"
          className="glass-dropdown absolute left-0 top-11 z-50 w-64 rounded-2xl p-2"
        >
          <p className="px-3 pb-1.5 pt-2 n-label-regular uppercase tracking-wide text-text-muted">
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
                  'flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left transition-colors disabled:opacity-60',
                  isActive ? 'bg-primary-bg text-primary-light' : 'hover:bg-white/5',
                )}
              >
                <span className="flex min-w-0 flex-col">
                  <span
                    className={clsx(
                      'truncate n-p3-medium',
                      isActive ? 'text-primary-light' : 'text-text-primary',
                    )}
                  >
                    {org.name}
                  </span>
                  <span className="n-label-regular capitalize text-text-muted">{org.role}</span>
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
