import React, { useMemo } from 'react';
import clsx from 'clsx';
import { Mail, Sparkles, AlertTriangle, MessageCircleQuestion } from 'lucide-react';
import { buildMemberHistory, toActionItem, EXTRACT_TO_INGEST } from '@data/activitySource';
import { useAppDispatch, useAppSelector } from '@store/store';
import { makeSelectExtractedItems, toggleExtractedItem } from '@store/slices/extractedActivitySlice';
import { UserAvatar } from '@components/UserAvatar';
import type { TeamMember, IngestSource, MemberDay } from '@appTypes/models';
import { ActionItemList } from '@components/MyDay';
import { ActivityHeatmap, type ActivityDay, type MetricKey } from './ActivityHeatmap';
import { ActivitySummaryTiles } from './ActivitySummaryTiles';
import { CheckinCalls } from './CheckinCalls';
import { SourceCountRow } from './SourceCountRow';
import { StatusBadge } from './StatusBadge';
import { timeAgo } from './statusMeta';
import type { DayRange } from './DashboardFilters';

/**
 * Client-side stand-in for the twin's synthesis (FR-1.x). Reads the same
 * history the charts do and reduces it to one plain-English line — reads like
 * the twin wrote it, but it's deterministic template output (no LLM).
 */
function buildSummary(member: TeamMember, history: MemberDay[]): string {
  const first = member.name.split(' ')[0];
  const sum = (src: IngestSource) => history.reduce((s, d) => s + (d.sources[src]?.count ?? 0), 0);
  const jira = sum('Jira');
  const bitbucket = sum('Bitbucket');

  const checkinDays = history.filter((d) => d.sources['Check-in']).length;
  const checkinRate = history.length ? checkinDays / history.length : 0;

  const primary = jira === 0 && bitbucket === 0 ? null : jira >= bitbucket ? 'Jira' : 'Bitbucket';

  const total = (rows: MemberDay[]) =>
    rows.reduce((s, d) => s + (d.sources.Jira?.count ?? 0) + (d.sources.Bitbucket?.count ?? 0), 0);
  const mid = Math.floor(history.length / 2);
  const early = total(history.slice(0, mid));
  const late = total(history.slice(mid));
  const trend = late > early * 1.25 ? 'picking up' : late < early * 0.75 ? 'winding down' : 'steady';

  const lead = primary ? `mostly in ${primary}, ${trend} this week` : 'a quiet week so far';
  const checkins =
    checkinRate >= 0.6
      ? 'checking in regularly'
      : checkinRate > 0
        ? 'check-ins have been spotty'
        : 'no recent check-ins';

  let tail = '';
  if (member.status === 'blocked') {
    const d = member.blockedForDays ?? 1;
    tail = ` — blocked for ${d} day${d === 1 ? '' : 's'}`;
  } else if (member.status === 'needs-input') {
    tail = ' — flagged for your input';
  }

  return `${first} is ${lead}, ${checkins}${tail}.`;
}

interface MemberDashboardProps {
  member: TeamMember;
  days: DayRange;
  /** Which count the activity heatmap visualizes — set by the caller's own source filter. */
  metric: MetricKey;
}

const toActivityDay = (day: MemberDay): ActivityDay => ({
  date: day.date,
  jira: day.sources.Jira?.count ?? 0,
  bitbucket: day.sources.Bitbucket?.secondaryCount ?? 0,
  email: day.sources.Email?.count ?? 0,
});

/**
 * One person's profile. Leads with who they are, their status, current work,
 * a twin-synthesized summary, and (when relevant) a needs-attention callout —
 * then the supporting analytics (a single-metric activity heatmap: Jira
 * tickets, Bitbucket commits, or Gmail tasks, driven by the `metric` prop)
 * and, person-scoped only per the platform's manager-vs-member split, action
 * items and an email task list. Used both for the admin's per-person
 * drill-in and, locked to the caller's own identity, the member's own
 * "My day" page. Render with `key={member.id}` so state resets per person.
 */
export const MemberDashboard: React.FC<MemberDashboardProps> = ({ member, days, metric }) => {
  const dispatch = useAppDispatch();
  // Single source of truth: whatever "Extract now" on Integrations has
  // generated for this person. Everything below derives from this one list.
  const extractedItems = useAppSelector(makeSelectExtractedItems(member.id));

  // Jira-sourced extractions read as action items; Gmail-sourced ones read as
  // email tasks. Bitbucket never populates either list — same convention the
  // old mock generators followed.
  const actionItems = useMemo(
    () => extractedItems.filter((i) => i.source === 'Jira').map((i) => toActionItem(i, 'Jira')),
    [extractedItems],
  );
  const emailTasks = useMemo(
    () => extractedItems.filter((i) => i.source === 'Gmail').map((i) => toActionItem(i, 'Email')),
    [extractedItems],
  );
  const toggleItem = (itemId: string) => dispatch(toggleExtractedItem({ userId: member.id, itemId }));
  const openActionCount = member.openActionItems + actionItems.filter((i) => !i.done).length;

  // The profile header (status/current work) reads from the most recent
  // extraction when one exists — a real ingestion pipeline would overwrite
  // these the same way. Falls back to the roster's own fields (the honest
  // "no activity ingested yet" placeholder) for anyone who hasn't extracted.
  const latestExtracted = useMemo(
    () => (extractedItems.length ? [...extractedItems].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] : null),
    [extractedItems],
  );
  const effectiveMember = useMemo<TeamMember>(
    () =>
      latestExtracted
        ? {
            ...member,
            status: 'on-track',
            currentTask: latestExtracted.title,
            source: EXTRACT_TO_INGEST[latestExtracted.source],
            lastCheckIn: latestExtracted.createdAt,
          }
        : member,
    [member, latestExtracted],
  );

  const fullHistory = useMemo(() => buildMemberHistory(extractedItems), [extractedItems]);

  // Today/active-days/most-active-day tiles — scoped to the day-range picker.
  const activitySummaryData = useMemo(() => {
    const history = fullHistory.slice(-days);
    return history.map(toActivityDay).map((d) => ({ date: d.date, count: d.jira + d.bitbucket + d.email }));
  }, [fullHistory, days]);

  // The heatmap always shows the full ~6-month history, independent of the
  // day-range picker — that picker only scopes the summary tiles above.
  const sixMonthActivity: ActivityDay[] = useMemo(() => fullHistory.map(toActivityDay), [fullHistory]);

  const todaySources = fullHistory[fullHistory.length - 1].sources;

  // Twin-style one-liner, synthesized from the same history the charts use.
  const summary = useMemo(
    () => buildSummary(effectiveMember, fullHistory.slice(-days)),
    [effectiveMember, fullHistory, days],
  );

  // Needs-attention callout — only for the states a manager should act on.
  // Keyed off effectiveMember so a fresh extraction (always 'on-track')
  // correctly supersedes a stale blocked/needs-input flag.
  const attention = useMemo(() => {
    const entries = Object.values(todaySources);
    if (effectiveMember.status === 'blocked') {
      const d = effectiveMember.blockedForDays ?? 1;
      return {
        tone: 'error' as const,
        icon: AlertTriangle,
        title: `Blocked for ${d} day${d === 1 ? '' : 's'}`,
        detail: entries.find((e) => e?.status === 'blocked')?.detail,
      };
    }
    if (effectiveMember.status === 'needs-input') {
      return {
        tone: 'primary' as const,
        icon: MessageCircleQuestion,
        title: 'Flagged by the twin for your input',
        detail: entries.find((e) => e?.status === 'needs-input')?.detail,
      };
    }
    return null;
  }, [effectiveMember.status, effectiveMember.blockedForDays, todaySources]);

  const AttnIcon = attention?.icon;

  return (
    <div className="flex flex-col gap-6">
      {/* Profile header — who, status, current work (leads the page) */}
      <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-white/5 p-4 md:p-5">
        <div className="flex items-center gap-3">
          <UserAvatar name={member.name} avatarUrl={member.avatarUrl} size={44} className="ring-1 ring-white/10" />
          <div className="min-w-0">
            <h3 className="n-h4 text-text-primary">{member.name}</h3>
            <p className="n-label-regular text-text-secondary">
              {member.role} · {member.team}
            </p>
          </div>
          <StatusBadge status={effectiveMember.status} className="ml-auto" />
        </div>

        {/* Twin-synthesized summary */}
        <div className="flex items-start gap-2 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 py-2.5">
          <Sparkles size={14} className="mt-0.5 shrink-0 text-primary-light" />
          <p className="n-p3 text-text-secondary">{summary}</p>
        </div>

        {/* Current work */}
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.03] p-3">
          <span className="n-label-medium uppercase tracking-wide text-text-muted">
            {effectiveMember.source === 'Check-in' ? 'From check-in' : `via ${effectiveMember.source}`}
          </span>
          <p className="n-p3 mt-1.5 text-text-primary/90">{effectiveMember.currentTask}</p>
        </div>

        <SourceCountRow sources={todaySources} />

        <div className="flex items-center gap-4 text-text-muted n-label-regular">
          <span>Checked in {timeAgo(effectiveMember.lastCheckIn)}</span>
          {openActionCount > 0 && <span>{openActionCount} open action items</span>}
        </div>
      </div>

      <CheckinCalls userId={member.id} memberName={member.name} />

      {/* Needs-attention callout — the reason a manager drilled in */}
      {attention && AttnIcon && (
        <div
          className={clsx(
            'flex items-start gap-3 rounded-2xl border p-4',
            attention.tone === 'error'
              ? 'border-error-border bg-error-bg text-error'
              : 'border-primary-border bg-primary-bg text-primary-light',
          )}
        >
          <AttnIcon size={18} className="mt-0.5 shrink-0" />
          <div className="flex flex-col gap-0.5">
            <p className="n-p3-medium">{attention.title}</p>
            {attention.detail && (
              <p className="n-label-regular text-text-secondary">{attention.detail}</p>
            )}
          </div>
        </div>
      )}

      {/* Supporting analytics — the evidence behind the summary */}
      <ActivitySummaryTiles data={activitySummaryData} />

      <ActivityHeatmap data={sixMonthActivity} metric={metric} />

      {/* Jira-extracted action items — person-scoped only */}
      <ActionItemList items={actionItems} onToggle={toggleItem} />

      {/* Gmail-extracted tasks — person-scoped only, never rolled into team-wide views */}
      <ActionItemList items={emailTasks} onToggle={toggleItem} title="Email tasks" icon={Mail} />
    </div>
  );
};

export default MemberDashboard;
