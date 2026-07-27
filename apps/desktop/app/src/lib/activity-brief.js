// Builds a compact, plain-text brief of a member's recent work so Sami can
// ask grounded follow-ups during the daily check-in. Everything is defensive:
// missing fields just get skipped. Kept short on purpose — this is injected
// into the call instructions, not a report.

function fmtUSD(n) {
  const v = Number(n) || 0;
  return v >= 1 ? `$${v.toFixed(0)}` : `$${v.toFixed(2)}`;
}

function isSameLocalDay(iso, ref) {
  if (!iso) return false;
  const d = new Date(iso);
  return d.getFullYear() === ref.getFullYear()
    && d.getMonth() === ref.getMonth()
    && d.getDate() === ref.getDate();
}

// payload: the object from window.tokenAPI.getUsage()
// checkins: the array from window.tokenAPI.listCheckins()
export function buildActivityBrief(payload, checkins) {
  const lines = [];
  const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
  const records = Array.isArray(payload?.records) ? payload.records : [];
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
