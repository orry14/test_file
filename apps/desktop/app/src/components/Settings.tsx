import React, { useEffect, useMemo, useRef, useState } from 'react';
import { primeShowCost } from '../lib/cost';

// Profile photos are downscaled to a 256px square before they're stored/synced,
// so the base64 stays tiny (~15–30 KB) — well under the backend's avatar cap and
// the Cosmos document limit. Cover-crop (fill the square, center the overflow) so
// non-square uploads don't get squished.
const AVATAR_PX = 256;
async function fileToAvatarDataUrl(file: File) {
  const dataUrl = await new Promise<any>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error || new Error('Could not read that file.'));
    fr.readAsDataURL(file);
  });
  const img = await new Promise<any>((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('That file is not a readable image.'));
    im.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_PX;
  canvas.height = AVATAR_PX;
  const ctx = canvas.getContext('2d');
  const scale = Math.max(AVATAR_PX / img.width, AVATAR_PX / img.height);
  const w = img.width * scale;
  const h = img.height * scale;
  ctx.drawImage(img, (AVATAR_PX - w) / 2, (AVATAR_PX - h) / 2, w, h);
  return canvas.toDataURL('image/jpeg', 0.85);
}

// Draft-based settings: edits accumulate locally; the Save button is dim
// until something changes, blue when there are unsaved edits, and green
// "Saved ✓" right after a successful save.
export default function Settings({ onLoggedOut, aiAvailable }: { onLoggedOut?: () => void; aiAvailable?: boolean }) {
  const [saved, setSaved] = useState<any>(null);   // last persisted state (flat)
  const [full, setFull] = useState<any>(null);     // unflattened settings — org knobs, consent
  const [draft, setDraft] = useState<any>(null);   // what the form shows
  const [phase, setPhase] = useState('idle'); // idle | saving | saved
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Enrollment is an immediate action, not part of the draft/save flow above
  // (there's nothing to "undo" — it either binds this device or it doesn't).
  const [syncStatus, setSyncStatus] = useState<any>(null);   // { enrolled, memberId, deviceId } | null while loading
  const [enrollToken, setEnrollToken] = useState('');
  const [enrolling, setEnrolling] = useState(false);
  const [enrollMsg, setEnrollMsg] = useState<{ ok: boolean; text: string } | null>(null);      // { ok: bool, text: string } | null
  const [loggingOut, setLoggingOut] = useState(false);

  const loadSyncStatus = () => window.tokenAPI.syncStatus().then(setSyncStatus);

  // The check-in companion keys are shared (bundled config / fetched from the
  // API once enrolled), not per-person — so we show their status read-only
  // rather than an editable field.
  const [companion, setCompanion] = useState<any>(null); // { configured, source }

  // Environment → endpoint map from the main process (store.cjs
  // SYNC_ENVIRONMENTS) plus the config-resolved endpoint, for previewing what
  // the dropdown selection points at. Users pick an environment; URLs are
  // never typed.
  const [syncEnvs, setSyncEnvs] = useState<Record<string, string>>({});
  const [configEndpoint, setConfigEndpoint] = useState('');
  const [version, setVersion] = useState('');
  const [logMsg, setLogMsg] = useState('');

  // Hooks must sit above the early return below.
  const [screenPerm, setScreenPerm] = useState('granted');
  useEffect(() => {
    let dead = false;
    const read = () => {
      window.tokenAPI.screenPermissionStatus?.()
        .then((v) => { if (!dead) setScreenPerm(v || 'granted'); })
        .catch(() => {});
    };
    read();
    window.addEventListener('focus', read);
    return () => { dead = true; window.removeEventListener('focus', read); };
  }, []);
  const [cap, setCap] = useState<any>(null);
  useEffect(() => {
    let dead = false;
    Promise.resolve(window.tokenAPI?.captureStatus?.())
      .then((r) => { if (!dead && r) setCap(r); })
      .catch(() => {});
    return () => { dead = true; };
  }, []);

  // Project → org assignment. Rows save immediately (like enrollment), not
  // through the draft/save flow — each change is its own decision and the
  // retraction it triggers should not wait behind unrelated edits.
  const [projScope, setProjScope] = useState<any>(null);
  useEffect(() => {
    let dead = false;
    window.tokenAPI.projectSyncList?.()
      .then((r: any) => { if (!dead && r) setProjScope(r); })
      .catch(() => {});
    return () => { dead = true; };
  }, []);
  const setProjectRule = (project: string, rule: string) => {
    window.tokenAPI.projectSetSync?.({ project, rule })
      .then((r: any) => { if (r?.map) setProjScope((p: any) => ({ ...p, map: r.map })); })
      .catch(() => {});
  };

  const openLogs = async () => {
    try {
      const r = await window.tokenAPI.openLogs();
      setLogMsg(r?.ok ? `Opened ${r.path}` : `Couldn't open the log${r?.error ? `: ${r.error}` : ''}.`);
    } catch (e) { setLogMsg(`Couldn't open the log: ${String(e?.message || e)}`); }
  };
  const revealLogs = async () => {
    try {
      const r = await window.tokenAPI.revealLogs();
      setLogMsg(r?.ok ? `Revealed ${r.path}` : `Couldn't reveal the log${r?.error ? `: ${r.error}` : ''}.`);
    } catch (e) { setLogMsg(`Couldn't reveal the log: ${String(e?.message || e)}`); }
  };

  const [avatarErr, setAvatarErr] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const flatten = (s: any) => ({
    autostart: !!s.autostart,
    showCost: s.showCost === true,
    visionMatch: s.visionMatch === true,
    syncEnabled: !!s.sync?.enabled,
    syncEnvironment: s.sync?.environment || '',
    syncDisplayName: s.sync?.displayName || '',
    developerName: s.developerName || '',
    avatarDataUrl: s.avatarDataUrl || '',
    digestCadence: s.digestCadence || 'weekly',
    stuckMatchOptOut: !!s.stuckMatchOptOut,
    anthropicKey: s.anthropicKey || '',
    modelEnv: s.modelEnv || '',
  });

  const pickAvatar = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    setAvatarErr('');
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      edit({ avatarDataUrl: dataUrl });
    } catch (err) {
      setAvatarErr(String(err.message || err));
    }
  };

  const removeAvatar = () => {
    setAvatarErr('');
    edit({ avatarDataUrl: '' });
  };

  useEffect(() => {
    window.tokenAPI.getSettings().then((s) => {
      const flat = flatten(s);
      setSaved(flat);
      setDraft(flat);
      setFull(s);
      setSyncEnvs(s.syncEnvironments || {});
      setConfigEndpoint(s.sync?.endpoint || '');
      setVersion(s.appVersion || '');
      setCompanion({
        configured: !!(s.napster && s.napster.apiKey),
        companionId: s.napster?.companionId || '',
        voiceId: s.napster?.voiceId || '',
      });
    });
    loadSyncStatus();
    return () => clearTimeout(savedTimer.current);
  }, []);

  const doEnroll = async () => {
    if (!enrollToken.trim() || enrolling) return;
    setEnrolling(true);
    setEnrollMsg(null);
    try {
      const result = await window.tokenAPI.syncEnroll({ enrollToken: enrollToken.trim() });
      if (result.ok) {
        setEnrollMsg({ ok: true, text: `Enrolled — device ${result.deviceId.slice(0, 8)}…` });
        setEnrollToken('');
        await loadSyncStatus();
      } else {
        setEnrollMsg({ ok: false, text: result.error || 'Enrollment failed' });
      }
    } catch (e) {
      setEnrollMsg({ ok: false, text: String(e.message || e) });
    } finally {
      setEnrolling(false);
    }
  };

  const doLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await window.tokenAPI.syncLogout();
      onLoggedOut?.(); // App.jsx drops back to the Onboarding gate
    } finally {
      setLoggingOut(false);
    }
  };

  const dirty = useMemo(
    () => !!saved && !!draft && Object.keys(saved).some((k) => saved[k] !== draft[k]),
    [saved, draft]
  );

  const edit = (patch: any) => {
    setDraft((d: any) => ({ ...d, ...patch }));
    setPhase('idle'); // editing again clears the green state
  };

  const saveAll = async () => {
    if (!dirty || phase === 'saving') return;
    setPhase('saving');
    const avatarChanged = saved?.avatarDataUrl !== draft.avatarDataUrl;
    // Developer name only counts when there is no Display name — it's the
    // fallback for the team-facing name, but on its own it's just narration.
    const nameChanged =
      saved?.syncDisplayName !== draft.syncDisplayName.trim() ||
      (saved?.developerName !== draft.developerName.trim() && !draft.syncDisplayName.trim());
    const prefsChanged =
      saved?.digestCadence !== draft.digestCadence || saved?.stuckMatchOptOut !== draft.stuckMatchOptOut;
    primeShowCost(draft.showCost);
    const merged = await window.tokenAPI.setSettings({
      autostart: draft.autostart,
      showCost: draft.showCost,
      visionMatch: draft.visionMatch,
      digestCadence: draft.digestCadence,
      stuckMatchOptOut: draft.stuckMatchOptOut,
      sync: {
        enabled: draft.syncEnabled,
        environment: draft.syncEnvironment,
        displayName: draft.syncDisplayName.trim(),
      },
      developerName: draft.developerName.trim(),
      avatarDataUrl: draft.avatarDataUrl,
      anthropicKey: draft.anthropicKey.trim(),
      modelEnv: draft.modelEnv,
    });
    // Push the (now-persisted) photo and display name to the backend so the
    // team views render them. Best-effort — a sync failure shouldn't block
    // saving locally.
    if (avatarChanged || nameChanged || prefsChanged) {
      try {
        // Only the fields that actually changed go up — see the sync:profile
        // handler. A cleared name is not pushed: it falls back locally instead
        // of overwriting the roster name with the fallback.
        const r = await window.tokenAPI.syncProfile({
          avatar: avatarChanged,
          name: nameChanged && !!(draft.syncDisplayName.trim() || draft.developerName.trim()),
          digestCadence: draft.digestCadence,
          stuckMatchOptOut: draft.stuckMatchOptOut,
        });
        if (r && r.error) setAvatarErr(`Saved locally, but couldn't sync to the team: ${r.error}`);
      } catch (err) {
        setAvatarErr(`Saved locally, but couldn't sync to the team: ${String(err.message || err)}`);
      }
    }
    const flat = flatten(merged);
    setSaved(flat);
    setDraft(flat);
    setConfigEndpoint(merged.sync?.endpoint || '');
    setPhase('saved');
    clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setPhase('idle'), 2200);
  };

  if (!draft) return <div className="empty">Loading settings…</div>;

  const btnClass = phase === 'saved' ? 'save-btn saved' : dirty ? 'save-btn dirty' : 'save-btn';
  const btnLabel = phase === 'saved' ? 'Saved ✓' : phase === 'saving' ? 'Saving…' : 'Save';

  const nameForInitials = (draft.developerName || draft.syncDisplayName || '').trim();
  const avatarInitials = nameForInitials
    ? nameForInitials.split(/\s+/).slice(0, 2).map((w: string) => w[0]).join('').toUpperCase()
    : '?';

  return (
    <>
      {/* Save shares the title line: always visible, costing no extra height. */}
      <header className="win-header">
        <div className="wh-title">
          <h1>Settings</h1>
          <p>Startup · team sync · AI titling</p>
        </div>
        <div className="status">
          {dirty && <span className="save-hint">Unsaved changes</span>}
          <button className={btnClass} onClick={saveAll} disabled={!dirty || phase === 'saving'}>
            {btnLabel}
          </button>
        </div>
      </header>

      <main className="content">
    <div className="settings">
      <div className="card">
        <p className="panel-title">Build screenshots</p>
        <p className="panel-sub">
          When a session builds an app, a picture of what was built is saved with that
          session. It only ever captures a window it can positively tie to the project —
          by its title, its dev server, or a process the project launched — never your
          screen at large.
        </p>
        {screenPerm === 'granted' ? (
          <>
            <p className="set-note" style={{ color: '#7FD1AE' }}>Screen Recording is on.</p>
            <label className="set-row">
              <input
                type="checkbox"
                checked={draft.visionMatch}
                onChange={(e) => edit({ visionMatch: e.target.checked })}
              />
              <span>
                Smart window matching{' '}
                <span className="set-note">
                  (when nothing local identifies the app — a dev build titled “Electron”, a
                  simulator, a renamed window — up to 3 small window thumbnails are shown to
                  your own Claude subscription to pick the right one. Chat, mail and password
                  windows are never included, and the thumbnails are deleted right after.)
                </span>
              </span>
            </label>
          </>
        ) : (
          <>
            <p className="set-note">
              {screenPerm === 'denied'
                ? 'Screen Recording was declined, so build screenshots are off. macOS will not ask a second time, and reinstalling does not reset it — it has to be switched on by hand.'
                : 'Screen Recording has not been granted yet, so build screenshots are off.'}
            </p>
            <button
              type="button"
              className="save-btn"
              style={{ marginTop: 8, cursor: 'pointer' }}
              onClick={() => window.tokenAPI.openScreenRecordingSettings?.()}
            >
              Open Screen Recording settings
            </button>
            <p className="set-note" style={{ marginTop: 6 }}>
              Tick Ropeteam in the list, then quit and reopen the app. Not listed? Use the
              “+” button and add it from Applications.
            </p>
          </>
        )}
      </div>

      <div className="card">
        <p className="panel-title">Startup</p>
        <p className="panel-sub">Run the tracker agent automatically when this Mac starts.</p>
        <label className="set-row">
          <input
            type="checkbox"
            checked={draft.autostart}
            onChange={(e) => edit({ autostart: e.target.checked })}
          />
          <span>Start at login <span className="set-note">(installs a LaunchAgent; the app lives in the menu bar)</span></span>
        </label>
      </div>

      <div className="card">
        <p className="panel-title">Cost</p>
        <p className="panel-sub">Effort is measured in tokens. Turn this on to also see what it cost.</p>
        <label className="set-row">
          <input
            type="checkbox"
            checked={draft.showCost}
            onChange={(e) => edit({ showCost: e.target.checked })}
          />
          <span>Show cost <span className="set-note">(off by default — dollar figures stay hidden everywhere)</span></span>
        </label>
      </div>

      <div className="card">
        <p className="panel-title">Profile photo</p>
        <p className="panel-sub">
          A picture teammates and your manager see next to your name. It's shrunk to a small 256px
          square on this machine, then synced to the team on save. Without one, your initials show.
        </p>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 72, height: 72, borderRadius: '50%', overflow: 'hidden', flexShrink: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: 'rgba(255,255,255,0.08)', fontSize: 26, fontWeight: 600, color: 'var(--chart-tick-strong)',
            }}
          >
            {draft.avatarDataUrl
              ? <img src={draft.avatarDataUrl} alt="Your profile" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              : <span>{avatarInitials}</span>}
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="save-btn" type="button" style={{ cursor: 'pointer' }} onClick={() => fileInputRef.current?.click()}>
              {draft.avatarDataUrl ? 'Change photo' : 'Choose photo'}
            </button>
            {draft.avatarDataUrl && (
              <button className="save-btn" type="button" style={{ cursor: 'pointer' }} onClick={removeAvatar}>Remove</button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              style={{ display: 'none' }}
              onChange={pickAvatar}
            />
          </div>
        </div>
        {avatarErr && <p className="set-note" style={{ color: '#FF6B6B', marginTop: 8 }}>{avatarErr}</p>}
        {!syncStatus?.enrolled && (
          <p className="set-note" style={{ marginTop: 8 }}>
            You're not enrolled yet — your photo is saved on this Mac and will sync to the team once
            you enroll this device (below) with sharing on.
          </p>
        )}
      </div>

      <div className="card">
        <p className="panel-title">Team sync — Rope Team Protocol v1</p>
        <p className="panel-sub">
          Off by default. When enabled, session titles, descriptions, sub-task summaries, spend
          and your check-ins leave this machine — and if your org turns on transcript sync, the
          conversation itself, code included, with anything that looks like a secret stripped
          first. Conversations are stored encrypted on your org's server. Every payload is
          Ed25519-signed and logged locally.
        </p>
        <label className="set-row">
          <input
            type="checkbox"
            checked={draft.syncEnabled}
            onChange={(e) => edit({ syncEnabled: e.target.checked })}
          />
          <span>Share my summaries with my team</span>
        </label>
        <div className="set-field">
          <label>Environment</label>
          <select
            value={draft.syncEnvironment}
            onChange={(e) => edit({ syncEnvironment: e.target.value })}
          >
            <option value="">Team default</option>
            {Object.keys(syncEnvs).map((env) => (
              <option key={env} value={env}>
                {env.charAt(0).toUpperCase() + env.slice(1)}
              </option>
            ))}
          </select>
          <p className="set-note" style={{ marginTop: 4 }}>
            Server:{' '}
            <code>{syncEnvs[draft.syncEnvironment] || configEndpoint || '(not configured)'}</code>
            {!draft.syncEnvironment && ' — following the team config.'}
          </p>
        </div>
        <div className="set-field">
          <label>Display name</label>
          <input
            type="text"
            placeholder="Your name as teammates see it"
            maxLength={80}
            value={draft.syncDisplayName}
            onChange={(e) => edit({ syncDisplayName: e.target.value })}
          />
        </div>
        <div className="set-field">
          <label>Digest email cadence</label>
          <select
            value={draft.digestCadence}
            onChange={(e) => edit({ digestCadence: e.target.value })}
          >
            <option value="weekly">Weekly</option>
            <option value="daily">Daily</option>
            <option value="off">Off</option>
          </select>
          <p className="set-note" style={{ marginTop: 4 }}>
            How often the team digest lands in your inbox.
          </p>
        </div>
        <label className="set-row">
          <input
            type="checkbox"
            checked={!draft.stuckMatchOptOut}
            onChange={(e) => edit({ stuckMatchOptOut: !e.target.checked })}
          />
          <span>
            Suggest teammates who can unblock me{' '}
            <span className="set-note">
              (on by default — opt out and you're never DM'd a match, and your shipped work is
              never surfaced to someone else as the answer to their blocker)
            </span>
          </span>
        </label>
        <div className="set-field" style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
          <label>Device enrollment</label>
          {syncStatus === null ? (
            <p className="set-note">Checking…</p>
          ) : syncStatus.enrolled ? (
            <>
              <p className="set-note" style={{ color: '#7FD1AE' }}>
                ✓ Enrolled — member {syncStatus.memberId.slice(0, 8)}…, device {syncStatus.deviceId.slice(0, 8)}…
              </p>
              <div style={{ marginTop: 8 }}>
                <button className="save-btn dirty" onClick={doLogout} disabled={loggingOut} type="button">
                  {loggingOut ? 'Logging out…' : 'Log out'}
                </button>
                <p className="set-note" style={{ marginTop: 4 }}>
                  Unlinks this device and returns to sign-in. Your synced history is kept;
                  ask an admin to revoke this device from Team settings if it's being retired
                  for good.
                </p>
              </div>
            </>
          ) : (
            <>
              <p className="set-note">
                Not enrolled — paste a one-time enrollment token (minted by your admin, or by yourself
                via <code>POST /api/ropeteam/enroll-tokens</code>) to bind this device.
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                <input
                  type="text"
                  placeholder="enrollment token"
                  value={enrollToken}
                  onChange={(e) => setEnrollToken(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  className="save-btn dirty"
                  onClick={doEnroll}
                  disabled={!enrollToken.trim() || enrolling}
                  type="button"
                >
                  {enrolling ? 'Enrolling…' : 'Enroll'}
                </button>
              </div>
            </>
          )}
          {enrollMsg && (
            <p className="set-note" style={{ color: enrollMsg.ok ? '#7FD1AE' : '#FF6B6B', marginTop: 6 }}>
              {enrollMsg.text}
            </p>
          )}
        </div>
        <p className="set-note" style={{ marginTop: 8 }}>
          Once enrolled, syncing runs automatically (heartbeat every ~45s, a full session/check-in
          batch every ~3 min) whenever "Share my summaries" above is on — no separate start/stop
          button. See docs/SYNC-PROTOCOL.md.
        </p>
      </div>

      {/* Project → org assignment. The org-periods journal separates orgs by
          time; this is the project-level boundary for concurrent client work. */}
      {projScope && projScope.projects?.length > 0 && (
        <div className="card">
          <p className="panel-title">Projects</p>
          <p className="panel-sub">
            {projScope.orgs?.length > 1 ? (
              <>
                You're in more than one organization. A project set to an org syncs
                <b> only</b> there; “Don't sync” keeps it on this machine entirely.
                Unassigned projects follow whichever org this device is signed into.
                Changing a row also removes that project's already-synced sessions
                from any org it no longer belongs to, within a few minutes.
              </>
            ) : (
              <>
                Every project here syncs to your organization unless you set it to
                “Don't sync” — which also removes its already-synced sessions within
                a few minutes.
              </>
            )}
          </p>
          {(projScope.projects || []).slice(0, 60).map((p: any) => (
            <div key={p.name} className="set-row" style={{ display: 'flex', alignItems: 'center', gap: 10, justifyContent: 'space-between' }}>
              <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {p.name}{' '}
                <span className="set-note">
                  ({p.sessions} session{p.sessions === 1 ? '' : 's'}
                  {p.lastTs ? ` · last ${new Date(p.lastTs).toLocaleDateString()}` : ''})
                </span>
              </span>
              <select
                value={projScope.map?.[p.name] || ''}
                onChange={(e) => setProjectRule(p.name, e.target.value)}
                style={{ flexShrink: 0 }}
              >
                <option value="">
                  {projScope.orgs?.length > 1 ? 'Follows signed-in org' : 'Syncs (default)'}
                </option>
                {(projScope.orgs || []).map((o: any) => (
                  <option key={o.orgId} value={o.orgId}>Only {o.name}</option>
                ))}
                <option value="off">Don't sync</option>
              </select>
            </div>
          ))}
          {(projScope.projects || []).length > 60 && (
            <p className="set-note">Showing the 60 most recent projects.</p>
          )}
        </div>
      )}

      {/* A member must be able to see what leaves this machine without reading
          the source. */}
      <div className="card">
        <p className="panel-title">What leaves this machine</p>
        <p className="panel-sub">
          {full && full.sync && full.sync.transcriptSync ? (
            <>
              Your organization has turned on <b>transcript sync</b>. Alongside session titles,
              spend and the files and commands you touched, the conversation itself — code
              included — syncs and is stored encrypted on your org's server, readable by your
              team and project co-members. Anything that looks like a password, key or token is
              stripped before it leaves. Sessions you mark private are shared only as a cost in
              your totals — never their name, conversation or files — and nothing older than
              your org's history start date ever uploads.
            </>
          ) : (
            <>
              Session titles, spend, and the names of files and commands you touched. The
              conversation itself stays here — it only syncs if your organization turns on
              transcript sync, encrypted and with secrets stripped first, and this panel will
              say so. Sessions you mark private are shared only as a cost in your totals —
              never their name, conversation or files.
            </>
          )}
        </p>
      </div>

      {/* Consent is ON BY DEFAULT under the org knob — this card is the
          per-device OFF switch, and what syncs still stops at the org's
          history start date and skips private sessions. */}
      {full && full.sync && full.sync.transcriptSync && (
        <div className="card">
          <p className="panel-title">Conversation sync on this device</p>
          {full.transcriptOptOut ? (
            <>
              <p className="panel-sub">
                Off. Your organization runs transcript sync, but this device uploads no
                conversations while this stays off — cards, titles and totals still sync.
              </p>
              <button
                className="btn"
                onClick={() => {
                  const patch = {
                    transcriptOptOut: false,
                    transcriptConsentAt: new Date().toISOString(),
                  };
                  window.tokenAPI.setSettings(patch).then(() => {
                    setFull((f: any) => ({ ...f, ...patch }));
                  });
                }}
              >
                Turn conversation sync back on
              </button>
            </>
          ) : (
            <>
              <p className="panel-sub">
                On — your organization runs transcript sync, and it is on by default.
                Conversations — code included, secrets stripped — sync to your org's server,
                encrypted, back to the org's history start date. Marking a session private
                keeps — or takes — its conversation out, and turning this off stops uploads
                from this device.
              </p>
              <button
                className="btn"
                onClick={() => {
                  const patch = { transcriptOptOut: true };
                  window.tokenAPI.setSettings(patch).then(() => {
                    setFull((f: any) => ({ ...f, ...patch }));
                  });
                }}
              >
                Turn off on this device
              </button>
            </>
          )}
        </div>
      )}

      <div className="card">
        <p className="panel-title">AI session titling</p>
        <p className="panel-sub">
          Subagent and workflow sessions have no native titles, so the app names them — along with
          live session summaries and progress stories — by running your own Claude Code CLI. No API
          key, nothing billed: it uses the subscription you're already signed into, and the runs are
          kept out of your own session metrics.
        </p>
        <div className="set-field">
          <label>Status</label>
          <p className="set-note">
            {aiAvailable
              ? 'Claude Code CLI found — titling and summaries are running.'
              : 'No Claude Code CLI found on this machine. Install it and titling starts on its own.'}
          </p>
        </div>
        <div className="set-field" style={{ marginTop: 10 }}>
          <label>Developer name</label>
          <input
            type="text"
            placeholder="auto-detected"
            maxLength={80}
            value={draft.developerName}
            onChange={(e) => edit({ developerName: e.target.value })}
          />
          <p className="set-note" style={{ marginTop: 4 }}>
            Auto-detected from the team roster (once enrolled) or your Claude account — edit to
            override.
          </p>
        </div>
        <p className="set-note" style={{ marginTop: 8 }}>
          With a name, narration says “Edo is refactoring…” instead of “The developer”.
          Without the CLI, sessions fall back to a readable first-prompt excerpt.
        </p>
        <div className="set-field" style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
          <label>Anthropic API key</label>
          <p className="set-note">
            Bills your Anthropic API account directly for <b>this app's background generation
            only</b> — titles, summaries, stories. Claude Code in your terminal or editor is never
            affected. Leave empty to use the Claude account this machine is signed into.
          </p>
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            style={{ width: '100%', marginTop: 6, fontFamily: 'ui-monospace, monospace', fontSize: 12 }}
            placeholder="sk-ant-…"
            value={draft.anthropicKey}
            onChange={(e) => edit({ anthropicKey: e.target.value })}
          />
          {/(^|\n)\s*CLAUDE_CODE_USE_(FOUNDRY|BEDROCK|VERTEX)\s*=/.test(draft.modelEnv || '') && draft.anthropicKey.trim() ? (
            <p className="set-note" style={{ marginTop: 4, color: 'var(--amber)' }}>
              A gateway is configured under Model access below, so this key is ignored while the
              gateway is active.
            </p>
          ) : null}
        </div>
        <div className="set-field" style={{ marginTop: 14 }}>
          <label>Model access (advanced)</label>
          <p className="set-note">
            Env vars for a <b>gateway route</b> (Microsoft Foundry, Bedrock, Vertex), applied to
            this app's background generation only. Claude Code in your terminal or editor is never
            affected. One KEY=VALUE per line, e.g. a Foundry route:
          </p>
          <textarea
            rows={5}
            spellCheck={false}
            style={{ width: '100%', marginTop: 6, fontFamily: 'ui-monospace, monospace', fontSize: 12 }}
            placeholder={'CLAUDE_CODE_USE_FOUNDRY=1\nANTHROPIC_FOUNDRY_RESOURCE=…\nANTHROPIC_FOUNDRY_API_KEY=…\nANTHROPIC_DEFAULT_HAIKU_MODEL=…'}
            value={draft.modelEnv}
            onChange={(e) => edit({ modelEnv: e.target.value })}
          />
          <p className="set-note" style={{ marginTop: 4 }}>
            Stored only in this app's local settings file. Takes effect on the next
            generation tick after saving — no restart.
          </p>
        </div>
      </div>

      <div className="card">
        <p className="panel-title">Check-in companion</p>
        <p className="panel-sub">
          The daily check-in call with Edo runs through the Napster Companion API. These keys are
          shared across the team and managed centrally — you don't need to set anything up here.
        </p>
        <div className="set-field">
          <label>Status</label>
          {companion === null ? (
            <p className="set-note">Checking…</p>
          ) : companion.configured ? (
            <p className="set-note" style={{ color: '#7FD1AE' }}>
              ✓ Ready — companion configured centrally
              {syncStatus?.enrolled ? ' (kept up to date from the API)' : ' (from the bundled config)'}.
            </p>
          ) : (
            <p className="set-note" style={{ color: '#D9B96C' }}>
              Not configured yet. Enroll this device (above) to fetch the shared companion keys from
              the API, or ask your admin to add them to the app config.
            </p>
          )}
        </div>
      </div>

      <div className="card">
        <p className="panel-title">Diagnostics</p>
        <p className="panel-sub">
          If something misbehaves — a hang, a check-in that won't connect, a blank screen — open the
          log and send it over. It records what the app is doing (connections, sync, errors) with no
          prompt text or transcript content.
        </p>
        <div className="set-field" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="diag-btn" type="button" onClick={openLogs}>Open log file</button>
          <button className="diag-btn" type="button" onClick={revealLogs}>Show in Finder</button>
        </div>
        {logMsg && <p className="set-note" style={{ marginTop: 6 }}>{logMsg}</p>}

        {/* Screenshots fail silently otherwise: macOS only lists an app in
            Screen Recording once it has asked, so "no screenshots" and "never
            granted" look identical from the outside. */}
        <p className="set-note" style={{ marginTop: 12 }}>
          <strong>Build screenshots</strong>{' '}
          {cap
            ? cap.permission === 'granted'
              ? `— screen recording allowed · last check: ${cap.lastReason}`
              : cap.permission === 'n/a'
                ? `— last check: ${cap.lastReason}`
                : `— screen recording is ${cap.permission}. Allow Ropeteam under System Settings › Privacy & Security › Screen Recording, then reopen the app.`
            : '— checking…'}
        </p>
      </div>

      <div className="save-bar">
        <button className={btnClass} onClick={saveAll} disabled={!dirty || phase === 'saving'}>
          {btnLabel}
        </button>
        {dirty && <span className="save-hint">Unsaved changes</span>}
      </div>

      {version && (
        <p className="set-note" style={{ textAlign: 'center', marginTop: 18, opacity: 0.7 }}>
          Ropeteam v{version}
        </p>
      )}
    </div>
      </main>
    </>
  );
}
