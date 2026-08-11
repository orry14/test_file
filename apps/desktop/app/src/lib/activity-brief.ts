// Builds a compact, plain-text brief of a member's recent work so Sami can
// ask grounded follow-ups during the daily check-in. Everything is defensive:
// missing fields just get skipped. Kept short on purpose — this is injected
// into the call instructions, not a report.

function fmtUSD(n: unknown) {
  const v = Number(n) || 0;
  return v >= 1 ? `$${v.toFixed(0)}` : `$${v.toFixed(2)}`;
}

function isSameLocalDay(iso: string | undefined, ref: Date) {
  if (!iso) return false;
  const d = new Date(iso);
  return d.getFullYear() === ref.getFullYear()
    && d.getMonth() === ref.getMonth()
    && d.getDate() === ref.getDate();
}

// payload: the object from window.tokenAPI.getUsage()
// checkins: the array from window.tokenAPI.listCheckins()
// privateSessionIds: settings.privateSessionIds — sessions the member marked
//   private. This brief becomes the voice call's system prompt and leaves the
//   machine for the voice provider, so a private session must not be in it. An
//   untitled session's title is the member's own raw prompt text, which makes
//   this the most sensitive place a private session could surface.
export function buildActivityBrief(payload: any, checkins: any[], privateSessionIds: string[] = []) {
  const lines: string[] = [];
  const priv = new Set(Array.isArray(privateSessionIds) ? privateSessionIds : []);
  const all = Array.isArray(payload?.sessions) ? payload.sessions : [];
  const sessions = priv.size ? all.filter((s) => !priv.has(s.id)) : all;
  const allRecords = Array.isArray(payload?.records) ? payload.records : [];
  const records = priv.size
    ? allRecords.filter((r) => !(r && r.sessionId && priv.has(r.sessionId)))
    : allRecords;
  const now = new Date();

  // Recent sessions (newest first) — title + project.
  const recent = [...sessions]
    .sort((a, b) => String(b.lastTs || '').localeCompare(String(a.lastTs || '')))
    .slice(0, 6);
  if (recent.length) {
    lines.push('Recent work sessions (newest first):');
    for (const s of recent) {
      const title = (s.title || s.label || '').toString().trim();
      if (!title) continue;
      const proj = (s.project || '').toString().trim();
      const when = s.lastTs && isSameLocalDay(s.lastTs, now) ? 'today'
        : s.lastTs ? new Date(s.lastTs).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        : '';
      const bits = [`- ${title}`];
      if (proj) bits.push(`(${proj})`);
      if (when) bits.push(`- ${when}`);
      lines.push(bits.join(' '));
    }
  }

  // Today's rough activity from flat records.
  const todayRecords = records.filter((r) => isSameLocalDay(r.timestamp || r.ts, now));
  if (todayRecords.length) {
    const cost = todayRecords.reduce((sum, r) => sum + (Number(r.cost) || 0), 0);
    lines.push(`\nToday so far: ${todayRecords.length} requests, about ${fmtUSD(cost)} in model spend.`);
  }

  // Last few check-ins the member logged (any channel).
  const recentCheckins = Array.isArray(checkins) ? checkins.slice(0, 4) : [];
  if (recentCheckins.length) {
    lines.push('\nTheir last check-ins:');
    for (const c of recentCheckins) {
      const text = (c.text || '').toString().trim();
      if (!text) continue;
      lines.push(`- [${c.type || 'note'}] ${text.slice(0, 160)}`);
    }
  }

  return lines.join('\n').trim();
}
