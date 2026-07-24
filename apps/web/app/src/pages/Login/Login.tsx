import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, Navigate } from 'react-router-dom';
import { Mail, ArrowRight } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { setCurrentUser, selectIsAuthenticated, selectCurrentUser } from '@store/slices/userSlice';
import { authApi, toAuthUser, ApiError } from '@services/api';
import { saveStoredToken } from '@services/authStorage';
import type { AuthUser } from '@appTypes/models';

/** Where to land after login: admins → team overview, members → their own view. */
const homeFor = (user: AuthUser) => (user.role === 'admin' ? '/overview' : '/me');

type Step = 'email' | 'otp';
const OTP_LENGTH = 6;

/**
 * Login / auth entry. Passwordless email + OTP against team-management-api:
 *   1. POST /api/auth/signup     → emails a one-time code (whitelisted domains only)
 *   2. POST /api/auth/verify-otp → returns a JWT + the user (role decided here, once)
 * The rest of the app reads the role from Redux.
 */
export const Login: React.FC = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const isAuthenticated = useAppSelector(selectIsAuthenticated);
  const currentUser = useAppSelector(selectCurrentUser);

  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState('');
  const [expiresInSeconds, setExpiresInSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Already signed in? Skip the form and land on the role's home.
  if (isAuthenticated && currentUser) {
    return <Navigate to={homeFor(currentUser)} replace />;
  }

  const signIn = (accessToken: string, apiUser: Parameters<typeof toAuthUser>[0]) => {
    saveStoredToken(accessToken);
    const authUser = toAuthUser(apiUser);
    dispatch(setCurrentUser(authUser));
    navigate(homeFor(authUser), { replace: true });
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
      const res = await authApi.signup(trimmed);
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
      const { accessToken, user } = await authApi.verifyOtp(email, otp);
      signIn(accessToken, user);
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
      const res = await authApi.requestOtp(email);
      setExpiresInSeconds(res.expiresInSeconds);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not resend. Try again.');
    } finally {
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
          <p className="eyebrow">Welcome</p>
          <h1 className="h-title mt-2 text-text-primary">
            {step === 'email' ? (
              <>
                Sign in to your <span className="gradient-word">leadership</span> OS.
              </>
            ) : (
              'Enter your code.'
            )}
          </h1>
          <p className="n-p3 mt-2 text-text-secondary">
            {step === 'email' ? (
              'Enter your work email — we’ll send you a one-time code.'
            ) : (
              <>
                Code sent to <span className="text-text-primary">{email}</span>. Check your inbox.
              </>
            )}
          </p>

          {step === 'email' ? (
            <form onSubmit={sendCode} className="mt-6 space-y-4">
              <div>
                <label htmlFor="email" className="n-label mb-2 block text-text-dim">
                  Work email
                </label>
                <div className="relative">
                  <Mail
                    size={16}
                    className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-text-muted"
                  />
                  <input
                    id="email"
                    type="email"
                    autoFocus
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@napster.com"
                    className="w-full rounded-2xl border border-white/10 bg-white/5 py-3 pl-10 pr-4 n-p3 text-text-primary placeholder-text-dim transition-all focus:border-primary-border focus:bg-white/[0.08] focus:outline-none"
                  />
                </div>
              </div>

              {error && <p className="n-label-medium text-error">{error}</p>}

              <button
                type="submit"
                disabled={busy || !email.trim()}
                className="n-btn n-btn-primary n-btn-text w-full disabled:opacity-60"
              >
                {busy ? 'Sending…' : 'Send code'}
                <ArrowRight size={16} className="ml-2" />
              </button>
            </form>
          ) : (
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
          )}
        </div>

        <p className="mt-6 text-center n-label-regular text-text-muted">
          Scaffolding for your team — never surveillance.
        </p>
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
    <form onSubmit={submit} className="mt-6 space-y-4">
      <div>
        <label className="n-label mb-2 block text-text-dim">One-time code</label>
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
              className="aspect-square w-full max-w-[52px] rounded-xl border border-white/10 bg-white/5 text-center font-mono text-xl text-text-primary outline-none transition-colors focus:border-primary-border focus:bg-white/[0.08] disabled:opacity-60"
            />
          ))}
        </div>
      </div>

      <div className="flex items-center justify-between n-label-regular text-text-muted">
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
          className="text-primary-light hover:underline disabled:opacity-60"
        >
          Resend code
        </button>
      </div>

      {error && <p className="n-label-medium text-error">{error}</p>}

      <button
        type="submit"
        disabled={busy || otp.length < OTP_LENGTH}
        className="n-btn n-btn-primary n-btn-text w-full disabled:opacity-60"
      >
        {busy ? 'Verifying…' : 'Sign in'}
        <ArrowRight size={16} className="ml-2" />
      </button>

      <button
        type="button"
        onClick={onBack}
        className="w-full text-center n-label-regular text-text-muted hover:text-text-secondary"
      >
        ← Use a different email
      </button>
    </form>
  );
};

export default Login;
