import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquare, ArrowRight } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectCurrentUser } from '@store/slices/userSlice';
import { resolveTeamMember } from '@data/resolveMember';
import {
  fetchRoster,
  fetchTeams,
  selectRoster,
  selectSelectedTeam,
  selectTeamsForUser,
} from '@store/slices/teamsSlice';
import { MemberDashboard, PillGroup, METRICS, type DayRange, type MetricKey } from '@components/Dashboard';
import { CollaboratorList, JoinTeamPanel } from '@components/MyDay';
import type { Collaborator } from '@appTypes/models';

const DAY_RANGES: DayRange[] = [1, 7, 14, 30];

/**
 * Team-member personal view (FR-4.1): the exact same dashboard the admin sees
 * when drilling into a person, locked to the logged-in member's own identity.
 */
export const MyDay: React.FC = () => {
  const dispatch = useAppDispatch();
  const user = useAppSelector(selectCurrentUser);
  const roster = useAppSelector(selectRoster);
  const selectedTeam = useAppSelector(selectSelectedTeam);
  const myTeams = useAppSelector(selectTeamsForUser(user?.id));
  const [days, setDays] = useState<DayRange>(7);
  const [metric, setMetric] = useState<MetricKey>('jira');

  useEffect(() => {
    dispatch(fetchTeams());
    dispatch(fetchRoster());
  }, [dispatch]);

  // The real signed-in account — no persona stand-in.
  const member = useMemo(() => (user ? resolveTeamMember(user) : null), [user]);

  // Real teammates from the globally-selected team (TopBar switcher).
  const collaborators: Collaborator[] = useMemo(() => {
    if (!selectedTeam || !member) return [];
    const ids = new Set(selectedTeam.memberIds);
    return roster
      .filter((m) => ids.has(m.id) && m.id !== member.id)
      .slice(0, 4)
      .map((m) => ({ member: m, reason: `Also on ${selectedTeam.name}` }));
  }, [roster, selectedTeam, member]);

  const firstName = (user?.name ?? 'there').split(' ')[0];

  if (!member) return null;

  return (
    <div className="flex flex-col gap-6">
      {/* Page header */}
      <div className="flex flex-col gap-1">
        <p className="eyebrow">My day</p>
        <h1 className="h-title text-text-primary">
          Good to see you, <span className="gradient-word">{firstName}</span>.
        </h1>
        <p className="n-p2 mt-1 text-text-secondary">
          Here’s your slice — pulled from your work, not a form you had to fill in.
        </p>
      </div>

      {myTeams.length === 0 ? (
        // Not on any team yet — the join-a-team empty state instead of a dashboard
        // that would have nothing to show.
        <JoinTeamPanel />
      ) : (
        <>
          {/* Daily check-in CTA */}
          <Link
            to="/twin"
            className="group block rounded-2xl border border-primary-border bg-primary-bg p-5 transition-all hover:-translate-y-0.5 md:p-6"
          >
            <div className="flex items-center gap-2 text-primary-light">
              <MessageSquare size={16} />
              <span className="n-label-semibold uppercase tracking-wide">Daily check-in</span>
            </div>
            <p className="n-p2 mt-2 text-text-primary">Do your 15-minute exchange with the twin.</p>
            <span className="mt-3 inline-flex items-center gap-1 n-p3-medium text-primary-light">
              Start check-in
              <ArrowRight size={14} className="transition-transform group-hover:translate-x-0.5" />
            </span>
          </Link>

          {/* Metric + time-range filters, scoped to this one person */}
          <div className="flex flex-wrap items-center gap-2.5">
            <PillGroup
              options={METRICS.map((m) => ({ key: m.key, label: m.label }))}
              active={metric}
              onChange={setMetric}
            />
            <PillGroup
              options={DAY_RANGES.map((d) => ({ key: d, label: d === 1 ? 'Today' : `${d}d` }))}
              active={days}
              onChange={setDays}
            />
          </div>

          <MemberDashboard key={member.id} member={member} days={days} metric={metric} />

          {collaborators.length > 0 && <CollaboratorList collaborators={collaborators} />}
        </>
      )}
    </div>
  );
};

export default MyDay;
