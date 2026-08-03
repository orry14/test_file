import React from 'react';
import { UserPlus, Check, X, Inbox } from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import {
  selectPendingJoinRequests,
  approveRequest,
  rejectRequest,
} from '@store/slices/joinRequestsSlice';
import { timeAgo } from '@components/Dashboard';

/**
 * Admin/manager view of pending "request to join a team" submissions. Approve
 * adds the member to the team; reject dismisses. UI-only mock for the demo —
 * reads/writes the joinRequests slice. Swap for GET /api/teams/join-requests +
 * approve/reject once the backend lands.
 */
export const JoinRequestsPanel: React.FC = () => {
  const dispatch = useAppDispatch();
  const pending = useAppSelector(selectPendingJoinRequests);

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
      <div className="flex items-center gap-2">
        <div className="grid h-9 w-9 place-items-center rounded-xl border border-primary-border bg-primary-bg text-primary-light">
          <UserPlus size={18} />
        </div>
        <div className="flex flex-1 flex-col">
          <h2 className="n-h4 text-text-primary">Join requests</h2>
          <p className="n-label-regular text-text-muted">
            People asking to join a team — approve to add them.
          </p>
        </div>
        {pending.length > 0 && (
          <span className="inline-flex items-center rounded-full border border-primary-border bg-primary-bg px-2.5 py-1 n-label-medium text-primary-light">
            {pending.length} pending
          </span>
        )}
      </div>

      {pending.length === 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-6 text-text-muted">
          <Inbox size={16} />
          <span className="n-p3">No pending requests.</span>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {pending.map((r) => (
            <li
              key={r.id}
              className="flex flex-col gap-3 rounded-xl border border-white/[0.06] bg-white/[0.03] p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="n-p3-medium text-text-primary">
                  {r.userName}{' '}
                  <span className="n-label-regular text-text-muted">· {r.userEmail}</span>
                </p>
                <p className="n-label-medium text-text-secondary">
                  wants to join <span className="text-text-primary">{r.teamName}</span>
                  <span className="text-text-muted"> · {timeAgo(r.createdAt)}</span>
                </p>
                {r.note && <p className="mt-0.5 n-label-regular text-text-muted">“{r.note}”</p>}
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => dispatch(approveRequest(r.id))}
                  className="inline-flex h-11 items-center justify-center whitespace-nowrap rounded-xl bg-primary px-4 text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110"
                >
                  <Check size={15} className="mr-1.5" />
                  Approve
                </button>
                <button
                  type="button"
                  onClick={() => dispatch(rejectRequest(r.id))}
                  className="inline-flex h-11 items-center justify-center whitespace-nowrap rounded-xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-text-primary transition-colors hover:bg-white/10"
                >
                  <X size={15} className="mr-1.5" />
                  Reject
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default JoinRequestsPanel;
