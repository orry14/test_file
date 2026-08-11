import React, { useEffect, useRef, useState } from 'react';
import { BrandMark } from '@components/BrandMark';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, MailX } from 'lucide-react';
import { invitesApi, orgsApi, usersApi, toAuthUser, ApiError } from '@services/api';
import type { ApiInvitePreview, InviteAccepted } from '@services/api';
import { saveActiveOrg, saveOrgToken, saveStoredUser } from '@services/authStorage';
import PageLoader from '@components/Feedback/PageLoader';

const OTP_LENGTH = 6;

const pageWash: React.CSSProperties = {
  background: 'var(--bg, #0f0f0f)',
};

type Stage =
  | { step: 'loading' }
  | { step: 'invalid' }
  | { step: 'preview'; invite: ApiInvitePreview }
  | { step: 'otp'; invite: ApiInvitePreview; expiresInSeconds: number };

/**
 * Invite landing — fully public. The link alone proves nothing: accepting
 * emails an OTP to the invited address, and only the verified code yields an
 * org token. A bad/expired/used token 404s at every step → the invalid state.
 */
export const InviteAccept: React.FC = () => {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [stage, setStage] = useState<Stage>({ step: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    invitesApi
      .preview(token)
      .then((invite) => {
        if (!cancelled) setStage({ step: 'preview', invite });
      })
      .catch(() => {
        if (!cancelled) setStage({ step: 'invalid' });
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  /** Org token in hand — persist it plus the org, then boot the app fresh. */
  const enter = async (res: InviteAccepted, invite: ApiInvitePreview) => {
    saveOrgToken(res.accessToken);
    // Persist the signed-in user too, not just the token: the boot gate reads
    // the stored profile synchronously, and leaving it empty makes the reload
    // depend on a single /api/me round-trip — one blip (a deploy swapping
    // under the request, a flaky connection) and a freshly joined member
    // lands on the login page holding a perfectly valid session.
    try {
      saveStoredUser(toAuthUser(await usersApi.me()));
    } catch {
      /* AuthGate revalidates on boot — the stored token still carries the day */
    }
    // The accept response has no slug — read the full row under the new token,
    // falling back to what the invite preview told us.
    const fallback = { orgId: res.orgId, slug: '', name: invite.orgName, role: res.role };
    try {
      const mine = await orgsApi.myOrgs();
      const m = mine.find((o) => o.orgId === res.orgId);
      saveActiveOrg(m ? { orgId: m.orgId, slug: m.slug, name: m.name, role: m.role } : fallback);
    } catch {
      saveActiveOrg(fallback);
    }
    window.location.assign('/');
  };

  /** Accept (or re-accept, for a resend) — the server emails an OTP. */
  const accept = async () => {
    if (stage.step !== 'preview' && stage.step !== 'otp') return;
    setError(null);
    setBusy(true);
    try {
      const res = await invitesApi.accept(token);
      if (res.requiresOtp) {
        setStage({ step: 'otp', invite: stage.invite, expiresInSeconds: res.expiresInSeconds });
      } else {
        await enter(res, stage.invite);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setStage({ step: 'invalid' });
      else {
        setError(
          err instanceof ApiError ? err.message : 'Could not accept the invitation. Try again.',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const verify = async (otp: string) => {
    if (stage.step !== 'otp') return;
    setError(null);
    setBusy(true);
    try {
      const res = await invitesApi.accept(token, otp);
      if (res.requiresOtp) setError('Something went wrong — try the code again.');
      else await enter(res, stage.invite);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setStage({ step: 'invalid' });
      else setError(err instanceof ApiError ? err.message : 'Invalid or expired code.');
    } finally {
      setBusy(false);
    }
  };

  if (stage.step === 'loading') return <PageLoader />;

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
          {stage.step === 'invalid' && (
            <div className="text-center">
              <MailX size={32} className="mx-auto text-text-muted" />
              <h1 className="mt-4 text-2xl font-semibold tracking-[-0.02em] text-text-primary">
                This invitation is no longer valid.
              </h1>
              <p className="mt-2 text-sm leading-normal text-text-secondary">
                It may have expired or already been used. Ask for a new invite link, or sign in if
                you already have an account.
              </p>
              <button
                type="button"
                onClick={() => navigate('/login')}
                className="mx-auto mt-6 flex items-center justify-center gap-2 rounded-xl bg-[var(--accent,#ececec)] px-5 py-[13px] text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110"
              >
                Go to sign in
                <ArrowRight size={15} />
              </button>
            </div>
          )}

          {stage.step === 'preview' && (
            <>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--accent,#ececec)]">
                You&rsquo;re invited
              </p>
              <h1 className="mt-2 text-2xl font-semibold tracking-[-0.02em] text-text-primary">
                Join {stage.invite.orgName}.
              </h1>
              <p className="mt-2 text-sm leading-normal text-text-secondary">
                {stage.invite.inviterName} invited{' '}
                <span className="text-text-primary">{stage.invite.email}</span> to their
                organization on Ropeteam.
              </p>

              {error && (
                <p className="mt-4 text-xs font-medium text-[var(--belay,#e5484d)]">{error}</p>
              )}

              <button
                type="button"
                onClick={accept}
                disabled={busy}
                className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent,#ececec)] py-[13px] text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:opacity-60"
              >
                {busy ? 'One moment…' : 'Accept invitation'}
                <ArrowRight size={15} />
              </button>
            </>
          )}

          {stage.step === 'otp' && (
            <>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--accent,#ececec)]">
                Check your inbox
              </p>
              <h1 className="mt-2 text-2xl font-semibold tracking-[-0.02em] text-text-primary">
                Enter your code.
              </h1>
              <p className="mt-2 text-sm leading-normal text-text-secondary">
                We emailed a code to{' '}
                <span className="text-text-primary">{stage.invite.email}</span>.
              </p>
              <OtpStep
                busy={busy}
                expiresInSeconds={stage.expiresInSeconds}
                error={error}
                onVerify={verify}
                onResend={accept}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
};

interface OtpStepProps {
  busy: boolean;
  expiresInSeconds: number;
  error: string | null;
  onVerify: (otp: string) => void;
  onResend: () => void;
}

/** Six-box OTP entry — the Login page's flow: auto-advance, paste distribution,
 *  expiry countdown, auto-submit once all six digits are present. */
const OtpStep: React.FC<OtpStepProps> = ({ busy, expiresInSeconds, error, onVerify, onResend }) => {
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

  // Auto-submit once complete, guarded against resubmitting the same code.
  useEffect(() => {
    if (otp.length === OTP_LENGTH && !busy && lastSubmittedRef.current !== otp) {
      lastSubmittedRef.current = otp;
      onVerify(otp);
    }
  }, [otp, busy, onVerify]);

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
    <div className="mt-6 space-y-3.5">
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
    </div>
  );
};

export default InviteAccept;
