import { useMemo } from 'react';
import { buildMemberHistory, getFallbackDate, HISTORY_DAYS } from '@data/activitySource';
import { synthesizeDay } from '@data/statusSynthesis';
import { useAppSelector } from '@store/store';
import type { TeamMember, MemberStatus, MemberDay } from '@appTypes/models';
import type { SourceFilter, DayRange } from '@components/Dashboard/DashboardFilters';
import type { PulseMetric } from '@components/Dashboard/TeamPulsePanel';
import type { RosterMember } from '@components/Dashboard/RosterDots';
import type { ActivityDay } from '@components/Dashboard/ActivityHeatmap';

const ATTENTION_STATUSES: MemberStatus[] = ['blocked', 'needs-input'];

export interface MemberSeriesEntry {
  member: TeamMember;
  series: { date: string; status: MemberStatus | null; detail?: string }[];
}

/** One day's Jira/Bitbucket/email counts — the raw volume behind a status. */
export interface VolumeDay {
  date: string; // ISO date
  jira: number;
  bitbucket: number;
  email: number;
}

interface UseDashboardDataArgs {
  members: TeamMember[];
  sourceFilter: SourceFilter;
  days: DayRange;
  search: string;
}

/**
 * All the derived data a team-scoped dashboard needs — the pulse score,
 * sub-metrics, volume/commit series, attention list, and roster. Scope-
 * agnostic: pass all 36 for the org-wide view, or a team-filtered subset for
 * the Teams page — the math is identical either way.
 */
export function useDashboardData({ members, sourceFilter, days, search }: UseDashboardDataArgs) {
  // One selector call for every member's extracted items (can't call a
  // per-member selector inside the loops below — rules of hooks). Everything
  // that used to read the mock `statusHistory` map now derives from this.
  const extractedByUser = useAppSelector((s) => s.extractedActivity.itemsByUser);

  const historyByMember = useMemo(() => {
    const map: Record<string, MemberDay[]> = {};
    members.forEach((member) => {
      map[member.id] = buildMemberHistory(extractedByUser[member.id] ?? []);
    });
    return map;
  }, [members, extractedByUser]);

  const memberSeries: MemberSeriesEntry[] = useMemo(
    () =>
      members.map((member) => {
        const history = historyByMember[member.id].slice(-days);
        const series = history.map((day) => {
          if (sourceFilter === 'All') {
            const { status, detail } = synthesizeDay(day);
            return { date: day.date, status, detail };
          }
          const entry = day.sources[sourceFilter];
          return { date: day.date, status: entry?.status ?? null, detail: entry?.detail };
        });
        return { member, series };
      }),
    [members, days, sourceFilter, historyByMember],
  );

  const todaySourcesByMember = useMemo(() => {
    const map: Record<string, MemberDay['sources']> = {};
    members.forEach((member) => {
      const history = historyByMember[member.id];
      map[member.id] = history[history.length - 1].sources;
    });
    return map;
  }, [members, historyByMember]);

  // `bitbucket` is commit volume (not PR count) — the per-day activity chart
  // reads as one number per integration, and PR-vs-commit granularity lives
  // in SourceCountRow's "today" chip instead.
  const volumeData: VolumeDay[] = useMemo(
    () =>
      Array.from({ length: days }, (_, dayIndex) => {
        let jira = 0;
        let bitbucket = 0;
        let email = 0;
        let date = '';
        memberSeries.forEach(({ member }) => {
          const day = historyByMember[member.id].slice(-days)[dayIndex];
          if (!day) return;
          date = day.date;
          jira += day.sources.Jira?.count ?? 0;
          bitbucket += day.sources.Bitbucket?.secondaryCount ?? 0;
          email += day.sources.Email?.count ?? 0;
        });
        return { date, jira, bitbucket, email };
      }),
    [memberSeries, days, historyByMember],
  );

  // Combined Jira+Bitbucket+email count per day — feeds ActivitySummaryTiles.
  const activitySummaryData = useMemo(
    () => volumeData.map((d) => ({ date: d.date, count: d.jira + d.bitbucket + d.email })),
    [volumeData],
  );

  // Team-wide activity heatmap — always the full ~6-month history, independent
  // of the day-range picker (which only scopes the summary tiles above).
  const sixMonthActivity: ActivityDay[] = useMemo(
    () =>
      Array.from({ length: HISTORY_DAYS }, (_, dayIndex) => {
        let jira = 0;
        let bitbucket = 0;
        let email = 0;
        // Date axis comes from the shared calendar, NOT from members — with an
        // empty roster (still loading) a '' date turned into NaN grid indexes
        // and crashed the heatmap.
        let date = getFallbackDate(dayIndex);
        members.forEach((member) => {
          const day = historyByMember[member.id][dayIndex];
          if (!day) return;
          date = day.date;
          jira += day.sources.Jira?.count ?? 0;
          bitbucket += day.sources.Bitbucket?.secondaryCount ?? 0;
          email += day.sources.Email?.count ?? 0;
        });
        return { date, jira, bitbucket, email };
      }),
    [members, historyByMember],
  );

  const dailyStats = useMemo(() => {
    const total = memberSeries.length || 1;
    return Array.from({ length: days }, (_, dayIndex) => {
      let blocked = 0;
      let needsInput = 0;
      let checkedIn = 0;
      memberSeries.forEach(({ series }) => {
        const s = series[dayIndex]?.status ?? 'idle';
        if (s === 'blocked') blocked += 1;
        if (s === 'needs-input') needsInput += 1;
        if (s === 'checked-in' || s === 'on-track') checkedIn += 1;
      });
      const checkedInRate = (checkedIn / total) * 100;
      const attentionRate = Math.min(100, ((blocked * 1.5 + needsInput) / total) * 100);
      const score = Math.round(Math.max(0, Math.min(100, 0.6 * checkedInRate + 0.4 * (100 - attentionRate))));
      const date = memberSeries[0]?.series[dayIndex]?.date ?? '';
      return { date, blocked, needsInput, checkedIn, score };
    });
  }, [memberSeries, days]);

  const today = dailyStats[dailyStats.length - 1] ?? { date: '', blocked: 0, needsInput: 0, checkedIn: 0, score: 0 };
  const openingDay = dailyStats[0] ?? today;
  const total = memberSeries.length;
  const scoreTrend = dailyStats.map((d) => d.score);
  const trendDates = dailyStats.map((d) => d.date);
  const scoreDelta = today.score - openingDay.score;

  const openActionItems = useMemo(
    () =>
      memberSeries.reduce((sum, { member }) => {
        const openExtracted = (extractedByUser[member.id] ?? []).filter(
          (i) => i.source === 'Jira' && !i.done,
        ).length;
        return sum + member.openActionItems + openExtracted;
      }, 0),
    [memberSeries, extractedByUser],
  );

  const pulseMetrics: PulseMetric[] = useMemo(() => {
    const checkedInRate = total ? (today.checkedIn / total) * 100 : 0;
    const blockedRate = total ? (today.blocked / total) * 100 : 0;
    const maxJira = Math.max(1, ...volumeData.map((d) => d.jira));
    const maxBitbucket = Math.max(1, ...volumeData.map((d) => d.bitbucket));
    const maxEmail = Math.max(1, ...volumeData.map((d) => d.email));
    const todayVolume = volumeData[volumeData.length - 1] ?? { jira: 0, bitbucket: 0, email: 0 };
    return [
      { label: 'Check-in rate', value: checkedInRate, color: 'var(--color-success)' },
      // % of the team NOT currently blocked — named for what the bar shows
      // (longer = healthier), not the raw blocked count (that's inverted below it).
      { label: 'Unblocked rate', value: 100 - blockedRate, color: 'var(--color-primary)' },
      { label: 'Jira flow', value: (todayVolume.jira / maxJira) * 100, color: 'var(--color-accent-indigo)' },
      { label: 'Bitbucket flow', value: (todayVolume.bitbucket / maxBitbucket) * 100, color: 'var(--color-tag-blue)' },
      { label: 'Email flow', value: (todayVolume.email / maxEmail) * 100, color: 'var(--color-accent-amber)' },
    ];
  }, [today, total, volumeData]);

  const oldestBlockedDays = useMemo(
    () =>
      Math.max(
        0,
        ...memberSeries
          .filter(({ series }) => series[series.length - 1]?.status === 'blocked')
          .map(({ member }) => member.blockedForDays ?? 0),
      ),
    [memberSeries],
  );

  const filteredSeries = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return memberSeries;
    return memberSeries.filter(
      ({ member }) =>
        member.name.toLowerCase().includes(q) ||
        member.role.toLowerCase().includes(q) ||
        member.currentTask.toLowerCase().includes(q),
    );
  }, [memberSeries, search]);

  const attentionSeries = useMemo(
    () =>
      filteredSeries
        .filter(({ series }) => ATTENTION_STATUSES.includes(series[series.length - 1]?.status ?? 'idle'))
        .sort((a, b) => {
          const blockedFirst = (s: typeof a) => (s.series[s.series.length - 1]?.status === 'blocked' ? 0 : 1);
          return blockedFirst(a) - blockedFirst(b) || a.member.name.localeCompare(b.member.name);
        }),
    [filteredSeries],
  );

  const rosterSeries = useMemo(
    () =>
      filteredSeries
        .filter(({ series }) => !ATTENTION_STATUSES.includes(series[series.length - 1]?.status ?? 'idle'))
        .sort((a, b) => a.member.name.localeCompare(b.member.name)),
    [filteredSeries],
  );

  const rosterMembers: RosterMember[] = useMemo(
    () =>
      rosterSeries.map(({ member, series }) => {
        const src = todaySourcesByMember[member.id];
        const itemCount = (src.Jira?.count ?? 0) + (src.Bitbucket?.count ?? 0);
        return {
          id: member.id,
          name: member.name,
          avatarUrl: member.avatarUrl,
          status: series[series.length - 1]?.status ?? null,
          itemCount,
        };
      }),
    [rosterSeries, todaySourcesByMember],
  );

  return {
    memberSeries,
    todaySourcesByMember,
    volumeData,
    activitySummaryData,
    sixMonthActivity,
    dailyStats,
    today,
    openingDay,
    total,
    scoreTrend,
    trendDates,
    scoreDelta,
    openActionItems,
    pulseMetrics,
    oldestBlockedDays,
    attentionSeries,
    rosterMembers,
  };
}
