import React, { useEffect, useRef, useState } from 'react';
import { Mail, ShieldCheck, KeyRound } from 'lucide-react';
import { useAppIcon } from '../lib/brand';

const OTP_LENGTH = 6; // matches the backend's auth.otpLength

// Segmented one-time-code input: one box per digit, auto-advance on typing,
// backspace walks left, pasting a full code fills every box, and completing
// the last digit auto-submits via onComplete.
function OtpInput({ value, onChange, onComplete, disabled }: { value: string; onChange: (v: string) => void; onComplete?: (v: string) => void; disabled?: boolean }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const focusIdx = (i: number) => refs.current[Math.max(0, Math.min(OTP_LENGTH - 1, i))]?.focus();

  const commit = (next: string) => {
    onChange(next);
    if (next.length === OTP_LENGTH) onComplete?.(next);
  };

  const handleChange = (i: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, '');
    if (!digits) return;
    const next = (value.slice(0, i) + digits + value.slice(i + digits.length)).slice(0, OTP_LENGTH);
    focusIdx(i + digits.length);
    commit(next);
  };

  const handleKey = (i: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace') {
      e.preventDefault();
      if (value[i]) {
        onChange(value.slice(0, i) + value.slice(i + 1));
      } else if (i > 0) {
        onChange(value.slice(0, i - 1) + value.slice(i));
        focusIdx(i - 1);
      }
    } else if (e.key === 'ArrowLeft') focusIdx(i - 1);
    else if (e.key === 'ArrowRight') focusIdx(i + 1);
    else if (e.key === 'Enter' && value.length === OTP_LENGTH) onComplete?.(value);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, OTP_LENGTH);
    if (!digits) return;
    focusIdx(digits.length - 1);
    commit(digits);
  };

  return (
    <div className="otp-boxes" onPaste={handlePaste}>
      {Array.from({ length: OTP_LENGTH }, (_, i) => (
        <input
          key={i}
          ref={(el) => { refs.current[i] = el; }}
          className="otp-box"
          type="text"
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          maxLength={OTP_LENGTH} // roomy so a paste into any box isn't clipped by the browser
          value={value[i] || ''}
          disabled={disabled}
          autoFocus={i === 0}
          onChange={(e) => handleChange(i, e)}
          onKeyDown={(e) => handleKey(i, e)}
          onFocus={(e) => e.target.select()}
        />
      ))}
    </div>
  );
}

// First-launch gate: sign in with your team email + OTP — the app then mints
// and redeems the one-time enrollment token itself (self-service, handled in
// the main process), binding this device's signing key to your account. The
// user never sees a token; pasting one stays available as a fallback for
// admin-mediated enrollment. App.jsx renders this INSTEAD of the app shell
// while un-enrolled and flips over the moment enrollment succeeds.

export default function Onboarding({ onEnrolled }: { onEnrolled?: () => void }) {
  const appIcon = useAppIcon();
  const [step, setStep] = useState('email');   // email | otp | token
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState('');

  useEffect(() => {
    window.tokenAPI.getSettings()
      .then((s) => setEndpoint(s.sync?.endpoint || ''))
      .catch(() => {});
  }, []);

  const fail = (msg?: string) => setError(msg || 'Something went wrong — try again.');

  const sendOtp = async () => {
    if (!email.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await window.tokenAPI.requestOtp({ email: email.trim() });
      if (r.ok) setStep('otp');
      else fail(r.error);
    } catch (e) {
      fail(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  // `code` lets the segmented input auto-submit with the freshest value the
  // moment the last digit lands (state may not have flushed yet).
  const verifyAndEnroll = async (code?: string) => {
    const finalOtp = (typeof code === 'string' ? code : otp).trim();
    if (finalOtp.length < OTP_LENGTH || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await window.tokenAPI.enrollWithOtp({ email: email.trim(), otp: finalOtp });
      if (r.ok) onEnrolled?.();
      else fail(r.error);
    } catch (e) {
      fail(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  const enrollWithToken = async () => {
    if (!token.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await window.tokenAPI.syncEnroll({ enrollToken: token.trim() });
      if (r.ok) onEnrolled?.();
      else fail(r.error);
    } catch (e) {
      fail(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  const onKey = (fn: () => void) => (e: React.KeyboardEvent) => { if (e.key === 'Enter') fn(); };

  return (
    <div className="onboarding">
      <div className="onboarding-card">
        <img className="onboarding-logo" src={appIcon} alt="Ropeteam" />
        <h1>Welcome to Ropeteam</h1>
        <p className="onboarding-sub">
          Ropeteam connects your work to your team — daily check-ins with Edo, live activity for
          your manager, zero keys to paste. Sign in once to link this device to your account.
        </p>

        {step === 'email' && (
          <div className="onboarding-field">
            <label><Mail size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Work email</label>
            <div className="onboarding-row">
              <input
                type="email"
                placeholder="you@napster.com"
                value={email}
                autoFocus
                onChange={(e) => { setEmail(e.target.value); setError(null); }}
                onKeyDown={onKey(sendOtp)}
              />
              <button onClick={sendOtp} disabled={!email.trim() || busy}>
                {busy ? 'Sending…' : 'Send code'}
              </button>
            </div>
            {error && <p className="onboarding-error">{error}</p>}
            <p className="onboarding-hint">
              We'll email you a one-time login code. Not in an organization yet? Ask your admin to invite you.
            </p>
          </div>
        )}

        {step === 'otp' && (
          <div className="onboarding-field">
            <label><ShieldCheck size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Enter the code sent to {email.trim()}</label>
            <OtpInput
              value={otp}
              onChange={(v) => { setOtp(v); setError(null); }}
              onComplete={(code) => verifyAndEnroll(code)}
              disabled={busy}
            />
            <button
              className="onboarding-cta"
              onClick={() => verifyAndEnroll()}
              disabled={otp.length < OTP_LENGTH || busy}
            >
              {busy ? 'Linking device…' : 'Sign in'}
            </button>
            {error && <p className="onboarding-error">{error}</p>}
            <p className="onboarding-hint">
              Wrong address?{' '}
              <button className="onboarding-link" onClick={() => { setStep('email'); setOtp(''); setError(null); }}>
                Change email
              </button>
              {' '}·{' '}
              <button className="onboarding-link" onClick={sendOtp} disabled={busy}>
                Resend code
              </button>
            </p>
          </div>
        )}

        {step === 'token' && (
          <div className="onboarding-field">
            <label><KeyRound size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />Enrollment token</label>
            <div className="onboarding-row">
              <input
                type="text"
                placeholder="paste the one-time token from your admin"
                value={token}
                autoFocus
                onChange={(e) => { setToken(e.target.value); setError(null); }}
                onKeyDown={onKey(enrollWithToken)}
              />
              <button onClick={enrollWithToken} disabled={!token.trim() || busy}>
                {busy ? 'Enrolling…' : 'Enroll'}
              </button>
            </div>
            {error && <p className="onboarding-error">{error}</p>}
          </div>
        )}

        <p className="onboarding-hint" style={{ marginTop: 18 }}>
          {step === 'token' ? (
            <button className="onboarding-link" onClick={() => { setStep('email'); setError(null); }}>
              ← Sign in with email instead
            </button>
          ) : (
            <button className="onboarding-link" onClick={() => { setStep('token'); setError(null); }}>
              Have an enrollment token from your admin?
            </button>
          )}
        </p>

        <div className="onboarding-foot">
          <ShieldCheck size={13} />
          <span>
            Signing in creates a signing key on this Mac and links it to your account — everything
            that leaves is signed by this device, anything that looks like a secret is stripped
            first, and sessions you mark private never leave at all.
          </span>
        </div>
        {endpoint && (
          <div className="onboarding-endpoint">
            Signing in to <code>{String(endpoint).replace(/^https?:\/\//, '').replace(/\/.*$/, '')}</code>
          </div>
        )}
      </div>
    </div>
  );
}
