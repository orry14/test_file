import React from 'react';
import { TeamFeed as TeamFeedPanel } from '@components/Dashboard';
import { useOrgSource } from '@data/orgSource';
import { LoadingState } from '@components/Feedback/LoadingState';

/**
 * Team feed — the day's activity as one scrolling stream. This used to be a
 * section on Overview; it's a daily habit surface, so it gets its own
 * destination and its own slot in the rail.
 *
 * No member scoping here (Overview's copy was scoped to the drilled-into
 * subtree): this page has no node in hand, so it shows every enrolled device
 * `useOrgSource` returns, which is already scoped to the caller server-side.
 */
export const TeamFeed: React.FC = () => {
  const org = useOrgSource();

  const header = (
    <div className="flex flex-col gap-1">
      <p className="eyebrow">Team feed</p>
      <h1 className="h-title text-text-primary">What the team's been up to.</h1>
      <p className="n-p2 mt-1 text-text-secondary">
        Every session, check-in and blocker as it lands — newest first.
      </p>
    </div>
  );

  // Elsewhere `telemetryLoading` is the cue to shimmer a number column while the
  // rest of the page stands. Here the stream IS the telemetry, so waiting for it
  // is the honest thing: releasing at `org.loading` alone flashed "nobody has
  // enrolled" for the second between the roster landing and the snapshot.
  if (org.loading || org.telemetryLoading) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <LoadingState label="Loading the team…" />
      </div>
    );
  }

  // Nothing merged into the stream. WHY changes what the reader should conclude:
  // a first fetch that never came back looks identical to an org where nobody has
  // the app, and printing the enrolment line over an outage blames the team for
  // it. Same trap ClimbFloors already fell into once.
  const err = org.telemetryError;
  const emptyState = (
    <div className="rounded-2xl border border-dashed border-white/10 bg-white/[0.02] px-6 py-14 text-center">
      {err ? (
        <>
          <p className="n-p2 text-text-secondary">Couldn't load the team's activity</p>
          <p className="mt-1.5 n-p3 text-text-muted">
            The request didn't come back ({err.status ? `HTTP ${err.status}` : 'no response'}
            {err.message ? ` — ${err.message}` : ''}). Nothing here is a statement about anyone's
            work; it keeps retrying on its own.
          </p>
        </>
      ) : (
        <>
          <p className="n-p2 text-text-secondary">No activity to show yet</p>
          <p className="mt-1.5 n-p3 text-text-muted">
            Nobody on the roster has a device sending sessions or check-ins, so there's nothing to
            stream here. Entries appear as members enroll their device and their first sync lands.
          </p>
        </>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      {header}
      <TeamFeedPanel devices={org.devices} emptyState={emptyState} />
    </div>
  );
};

export default TeamFeed;
