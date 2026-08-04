import React, { useEffect, useRef, useState } from 'react';
import { BrandMark } from '@components/BrandMark';
import { useNavigate, Navigate } from 'react-router-dom';
import { Mail, ArrowRight } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import {
  setCurrentUser,
  setActiveOrg,
  resetUser,
  selectIsAuthenticated,
  selectCurrentUser,
  selectActiveOrg,
} from '@store/slices/userSlice';
import {
  authApi,
  orgsApi,
  toAuthUser,
  ApiError,
  type ApiOrgMembershipSummary,
  type ApiOrgSummary,
  type ApiOrgRole,
} from '@services/api';
import { saveIdentityToken, saveOrgToken, clearStoredAuth } from '@services/authStorage';
import PageLoader from '@components/Feedback/PageLoader';
import type { AuthUser } from '@appTypes/models';

/** Where to land once inside an org: owners/admins → overview, members → their view. */
const homeForRole = (role: ApiOrgRole | AuthUser['role']) =>
  role === 'member' ? '/me' : '/overview';

type Step = 'email' | 'otp' | 'org';
const OTP_LENGTH = 6;

/* ------------------------------------------------------------ captcha ------
 * Cloudflare Turnstile, OFF by default. With no VITE_TURNSTILE_SITE_KEY set,
 * nothing below runs — no script tag, no widget, requests unchanged. With a
 * key, the widget renders in the email step and its token rides along as
 * `captchaToken` on the signup / request-otp calls for the API to verify.
 * -------------------------------------------------------------------------- */

const TURNSTILE_SITE_KEY: string | undefined = import.meta.env.VITE_TURNSTILE_SITE_KEY;
const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js';

interface TurnstileApi {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string;
      theme?: 'auto' | 'light' | 'dark';
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
    },
  ) => string;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileLoader: Promise<TurnstileApi> | null = null;

/** Loads the Turnstile script once per page, resolving with its API. */
const loadTurnstile = (): Promise<TurnstileApi> => {
  turnstileLoader ??= new Promise((resolve, reject) => {
    if (window.turnstile) {
      resolve(window.turnstile);
      return;
    }
    const script = document.createElement('script');
    script.src = TURNSTILE_SRC;
    script.async = true;
    script.onload = () => {
      if (window.turnstile) resolve(window.turnstile);
      else reject(new Error('Turnstile script loaded but did not initialise'));
    };
    script.onerror = () => reject(new Error('Turnstile script failed to load'));
    document.head.appendChild(script);
  });
  return turnstileLoader;
};

/** The rendered challenge box — reports a fresh token (or null on expiry). */
const TurnstileWidget: React.FC<{
  siteKey: string;
  onToken: (token: string | null) => void;
}> = ({ siteKey, onToken }) => {
  const holderRef = useRef<HTMLDivElement>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useEffect(() => {
    let disposed = false;
    let widgetId: string | undefined;
    loadTurnstile()
      .then((t) => {
        if (disposed || !holderRef.current) return;
        widgetId = t.render(holderRef.current, {
          sitekey: siteKey,
          theme: 'auto',
          callback: (token) => onTokenRef.current(token),
          'expired-callback': () => onTokenRef.current(null),
          'error-callback': () => onTokenRef.current(null),
        });
      })
      .catch(() => {
        // Script unreachable (blocked network etc.) — submit stays possible;
        // the API decides whether a missing token is acceptable.
        onTokenRef.current(null);
      });
    return () => {
      disposed = true;
      if (widgetId) window.turnstile?.remove(widgetId);
    };
  }, [siteKey]);

  return <div ref={holderRef} />;
};

const pageWash: React.CSSProperties = {
  background: 'var(--bg, #0f0f0f)',
};

/**
 * Login / auth entry. Passwordless email + OTP, then two-stage org auth:
 *   1. POST /api/auth/signup     → emails a one-time code
 *   2. POST /api/auth/verify-otp → IDENTITY token + the caller's org memberships
 *   3. POST /api/auth/switch-org → the ORG token every product call needs
 * Step 3 routes on membership count: none → create an org, one → switch straight
 * in, several → the picker below. The rest of the app reads role from Redux.
 */
const toMembershipSummary = (o: ApiOrgSummary): ApiOrgMembershipSummary => ({
  orgId: o.orgId,
  slug: o.slug,
  name: o.name,
  role: o.role,
});

export const Login: React.FC = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const isAuthenticated = useAppSelector(selectIsAuthenticated);
  const currentUser = useAppSelector(selectCurrentUser);
  const activeOrg = useAppSelector(selectActiveOrg);

  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  // Latest Turnstile token — stays null (and unsent) when captcha is off.
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [expiresInSeconds, setExpiresInSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Held locally until an org is picked — dispatching the user earlier would
  // flip `isAuthenticated` and bounce us out of the picker mid-flow.
  const [pendingUser, setPendingUser] = useState<AuthUser | null>(null);
  const [memberships, setMemberships] = useState<ApiOrgMembershipSummary[]>([]);

  // Already signed in with an org? Land on its home. Signed in WITHOUT an org,
  // the server decides — a stale local session must never route someone into
  // creating a second organization when they already belong to one.
  const [resolvingOrgs, setResolvingOrgs] = useState(false);
  useEffect(() => {
    if (!isAuthenticated || !currentUser || activeOrg || resolvingOrgs) return;
    setResolvingOrgs(true);
    orgsApi
      .myOrgs()
      .then(async (mine) => {
        if (mine.length === 0) {
          navigate('/signup/org', { replace: true });
        } else if (mine.length === 1) {
          await enterOrg(toMembershipSummary(mine[0]), currentUser);
        } else {
          setPendingUser(currentUser);
          setMemberships(mine.map(toMembershipSummary));
          setStep('org');
        }
      })
      .catch(() => {
        // Dead identity session — start over at the email form.
        clearStoredAuth();
        dispatch(resetUser());
      })
      .finally(() => setResolvingOrgs(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, currentUser, activeOrg]);

  if (isAuthenticated && currentUser && activeOrg) {
    return <Navigate to={homeForRole(activeOrg.role)} replace />;
  }
  if (isAuthenticated && currentUser) {
    return <PageLoader />;
  }

  /** Trade the identity session for an org session and enter the app. */
  const enterOrg = async (m: ApiOrgMembershipSummary, user: AuthUser) => {
    setError(null);
    setBusy(true);
    try {
      const res = await authApi.switchOrg(m.orgId);
      saveOrgToken(res.accessToken);
      dispatch(setActiveOrg({ orgId: res.orgId, slug: m.slug, name: m.name, role: res.role }));
      dispatch(setCurrentUser(user));
      navigate(homeForRole(res.role), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not enter that workspace.');
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim().toLowerCase();
    if (!trimmed) {
      setError('Enter your work email to continue.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const res = await authApi.signup(trimmed, captchaToken ?? undefined);
      setEmail(trimmed);
      setExpiresInSeconds(res.expiresInSeconds);
      setStep('otp');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not send a code. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const verify = async (otp: string) => {
    setError(null);
    setBusy(true);
    try {
      const { accessToken, user, memberships: mine } = await authApi.verifyOtp(email, otp);
      // Fresh identity session — drop any previous org session's leftovers.
      saveIdentityToken(accessToken);
      saveOrgToken(null);
      dispatch(setActiveOrg(null));
      const authUser = toAuthUser(user);
      if (mine.length === 0) {
        dispatch(setCurrentUser(authUser));
        navigate('/signup/org', { replace: true });
      } else if (mine.length === 1) {
        await enterOrg(mine[0], authUser);
      } else {
        setPendingUser(authUser);
        setMemberships(mine);
        setStep('org');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Invalid or expired code.');
    } finally {
      setBusy(false);
    }
  };

  const resend = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await authApi.requestOtp(email, captchaToken ?? undefined);
      setExpiresInSeconds(res.expiresInSeconds);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not resend. Try again.');
    } finally {
      setBusy(false);
    }
  };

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
            Welcome
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-[-0.02em] text-text-primary">
            {step === 'email'
              ? 'Sign in to your team OS.'
              : step === 'otp'
                ? 'Enter your code.'
                : 'Choose your workspace.'}
          </h1>
          <p className="mt-2 text-sm leading-normal text-text-secondary">
            {step === 'email' ? (
              'Enter your work email — we’ll send you a one-time code.'
            ) : step === 'otp' ? (
              <>
                Code sent to <span className="text-text-primary">{email}</span>. Check your inbox.
              </>
            ) : (
              <>
                Signed in as <span className="text-text-primary">{email}</span>. Pick where to go.
              </>
            )}
          </p>

          {step === 'email' ? (
            <form onSubmit={sendCode} className="mt-6 space-y-3">
              <div>
                <label
                  htmlFor="email"
                  className="mb-3 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted"
                >
                  Work email
                </label>
                <div className="relative">
                  <Mail
                    size={15}
                    className="pointer-events-none absolute left-[15px] top-1/2 -translate-y-1/2 text-text-muted"
                  />
                  <input
                    id="email"
                    type="email"
                    autoFocus
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    className="w-full rounded-xl border border-white/10 bg-white/5 py-[13px] pl-10 pr-3.5 text-sm text-text-primary placeholder-text-dim transition-[border-color] focus:border-[color-mix(in_oklab,var(--accent,#ececec)_55%,transparent)] focus:outline-none"
                  />
                </div>
              </div>

              {TURNSTILE_SITE_KEY && (
                <TurnstileWidget siteKey={TURNSTILE_SITE_KEY} onToken={setCaptchaToken} />
              )}

              {error && <p className="text-xs font-medium text-[var(--belay,#e5484d)]">{error}</p>}

              <button
                type="submit"
                disabled={busy || !email.trim()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent,#ececec)] py-[13px] text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:opacity-60"
              >
                {busy ? 'Sending…' : 'Send code'}
                <ArrowRight size={15} />
              </button>
            </form>
          ) : step === 'otp' ? (
            <OtpStep
              busy={busy}
              expiresInSeconds={expiresInSeconds}
              onVerify={verify}
              onResend={resend}
              onBack={() => {
                setStep('email');
                setError(null);
              }}
              error={error}
            />
          ) : (
            <OrgPicker
              memberships={memberships}
              busy={busy}
              error={error}
              onPick={(m) => pendingUser && enterOrg(m, pendingUser)}
            />
          )}
        </div>

        <p className="text-center text-xs text-text-muted">
          Scaffolding for your team — never surveillance.
        </p>
      </div>
    </div>
  );
};

interface OrgPickerProps {
  memberships: ApiOrgMembershipSummary[];
  busy: boolean;
  error: string | null;
  onPick: (m: ApiOrgMembershipSummary) => void;
}

/** Post-OTP org picker — one button per membership; picking one calls switch-org. */
const OrgPicker: React.FC<OrgPickerProps> = ({ memberships, busy, error, onPick }) => (
  <div className="mt-6 space-y-4">
    <div className="space-y-2">
      {memberships.map((m) => (
        <button
          key={m.orgId}
          type="button"
          onClick={() => onPick(m)}
          disabled={busy}
          className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-left transition-colors hover:bg-white/10 disabled:opacity-60"
        >
          <span className="min-w-0">
            <span className="block truncate text-sm text-text-primary">{m.name}</span>
            <span className="block truncate text-xs text-text-muted">{m.slug}</span>
          </span>
          <ArrowRight size={15} className="shrink-0 text-text-muted" />
        </button>
      ))}
    </div>

    {error && <p className="text-xs font-medium text-[var(--belay,#e5484d)]">{error}</p>}
  </div>
);

interface OtpStepProps {
  busy: boolean;
  expiresInSeconds: number;
  error: string | null;
  onVerify: (otp: string) => void;
  onResend: () => void;
  onBack: () => void;
}

/**
 * Six-box OTP entry — one input per digit, mirroring the Partnership Board flow:
 * auto-advance, backspace/arrow navigation, paste/SMS-autofill distribution, a
 * live expiry countdown, and auto-submit once all six digits are present.
 */
const OtpStep: React.FC<OtpStepProps> = ({
  busy,
  expiresInSeconds,
  error,
  onVerify,
  onResend,
  onBack,
}) => {
  const [otp, setOtp] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(expiresInSeconds);
  const inputsRef = useRef<Array<HTMLInputElement | null>>([]);
  const lastSubmittedRef = useRef<string | null>(null);

  useEffect(() => {
    setSecondsLeft(expiresInSeconds);
  }, [expiresInSeconds]);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const t = setInterval(() => setSecondsLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [secondsLeft]);

  // Auto-submit once all six digits are filled, guarded so the same code isn't
  // resubmitted twice when the user back-edits then retypes.
  useEffect(() => {
    if (otp.length === OTP_LENGTH && !busy && lastSubmittedRef.current !== otp) {
      lastSubmittedRef.current = otp;
      onVerify(otp);
    }
  }, [otp, busy, onVerify]);

  // Reset the dedup guard once the code is incomplete again (the user started
  // correcting it) so a corrected code can resubmit.
  useEffect(() => {
    if (otp.length < OTP_LENGTH) lastSubmittedRef.current = null;
  }, [otp]);

  const focusBox = (i: number) => {
    const el = inputsRef.current[Math.max(0, Math.min(OTP_LENGTH - 1, i))];
    el?.focus();
    el?.select();
  };

  const handleChange = (i: number) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, '');
    if (digits.length === 0) {
      setOtp(otp.slice(0, i) + otp.slice(i + 1));
      return;
    }
    // Distribute multi-digit input (paste / fast typing / SMS autofill) across boxes.
    const merged = (otp.slice(0, i) + digits).slice(0, OTP_LENGTH);
    setOtp(merged);
    focusBox(merged.length >= OTP_LENGTH ? OTP_LENGTH - 1 : merged.length);
  };

  const handleKeyDown = (i: number) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      if (otp[i]) {
        setOtp(otp.slice(0, i) + otp.slice(i + 1));
      } else if (i > 0) {
        setOtp(otp.slice(0, i - 1) + otp.slice(i));
        focusBox(i - 1);
      }
      e.preventDefault();
    } else if (e.key === 'ArrowLeft' && i > 0) {
      e.preventDefault();
      focusBox(i - 1);
    } else if (e.key === 'ArrowRight' && i < OTP_LENGTH - 1) {
      e.preventDefault();
      focusBox(i + 1);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (otp.length < OTP_LENGTH) return;
    lastSubmittedRef.current = otp;
    onVerify(otp);
  };

  const resend = () => {
    lastSubmittedRef.current = null;
    setOtp('');
    onResend();
    focusBox(0);
  };

  const mm = Math.floor(secondsLeft / 60)
    .toString()
    .padStart(2, '0');
  const ss = (secondsLeft % 60).toString().padStart(2, '0');

  return (
    <form onSubmit={submit} className="mt-6 space-y-3.5">
      <div>
        <label className="mb-3.5 block text-[11px] font-semibold uppercase tracking-[0.1em] text-text-muted">
          One-time code
        </label>
        <div className="flex justify-between gap-2">
          {Array.from({ length: OTP_LENGTH }).map((_, i) => (
            <input
              key={i}
              ref={(el) => {
                inputsRef.current[i] = el;
              }}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete={i === 0 ? 'one-time-code' : 'off'}
              maxLength={OTP_LENGTH}
              value={otp[i] ?? ''}
              onChange={handleChange(i)}
              onKeyDown={handleKeyDown(i)}
              onFocus={(e) => e.target.select()}
              autoFocus={i === 0}
              disabled={busy}
              aria-label={`Digit ${i + 1}`}
              className="aspect-square w-full max-w-[52px] rounded-xl border border-white/10 bg-white/5 text-center font-mono text-xl text-text-primary outline-none transition-[border-color] focus:border-[color-mix(in_oklab,var(--accent,#ececec)_55%,transparent)] disabled:opacity-60"
            />
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between text-xs text-text-muted">
        <span>
          {secondsLeft > 0 ? (
            <>
              Expires in{' '}
              <span className="font-mono text-text-secondary">
                {mm}:{ss}
              </span>
            </>
          ) : (
            'Code expired'
          )}
        </span>
        <button
          type="button"
          onClick={resend}
          disabled={busy}
          className="text-[var(--accent,#ececec)] hover:underline disabled:opacity-60"
        >
          Resend code
        </button>
      </div>

      {error && <p className="text-xs font-medium text-[var(--belay,#e5484d)]">{error}</p>}

      <button
        type="submit"
        disabled={busy || otp.length < OTP_LENGTH}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent,#ececec)] py-[13px] text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:opacity-60"
      >
        {busy ? 'Verifying…' : 'Sign in'}
        <ArrowRight size={15} />
      </button>

      <button
        type="button"
        onClick={onBack}
        className="w-full text-center text-xs text-text-muted transition-colors hover:text-text-secondary"
      >
        ← Use a different email
      </button>
    </form>
  );
};

export default Login;
