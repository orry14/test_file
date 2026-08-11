import React, { useEffect, useMemo, useState } from 'react';
import { BrandMark } from '@components/BrandMark';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  LogOut,
  Users,
  UserSearch,
} from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import {
  dismissOnboarding,
  resetUser,
  selectCurrentUser,
  setCurrentUser,
} from '@store/slices/userSlice';
import { fetchTeams, selectTeams, selectTeamsStatus, selectTeamsError } from '@store/slices/teamsSlice';
import { usersApi, toAuthUser } from '@services/api';
import ConfirmDialog from '@components/Feedback/ConfirmDialog';

/**
 * First-sign-in onboarding.
 *
 * For an admin, two things happen here: create teams, and see the team
 * situation. For a plain member there's just the one — team assignment
 * status from the REAL teams store (the teams they've been added to, or a
 * "no team assigned yet — contact your manager" notice). Integrations
 * (Gmail/Jira) used to have a step-1 card here too; that integration isn't
 * in use anymore, so it's gone rather than pointing at a dead feature.
 *
 * Completion semantics: with a team (or as admin), finishing/skipping calls
 * POST /api/me/onboarding/complete and the wizard never shows again. WITHOUT
 * a team, "skip" only dismisses for this session — so the wizard greets them
 * again next sign-in, and the first sign-in AFTER being assigned shows their
 * new team here before completing for good.
 */
export const Onboarding: React.FC = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const user = useAppSelector(selectCurrentUser);
  const teams = useAppSelector(selectTeams);
  const teamsStatus = useAppSelector(selectTeamsStatus);
  const teamsError = useAppSelector(selectTeamsError);
  const [completing, setCompleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Signing out here needs the same confirm-first friction as the TopBar's own
  // sign-out (a stray click can't drop the session) — onboarding just doesn't
  // have a TopBar to host it in yet.
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const signOut = () => {
    setConfirmSignOut(false);
    dispatch(resetUser());
    navigate('/login', { replace: true });
  };

  const isAdmin = user?.role === 'admin';
  const firstName = user?.name.split(' ')[0] ?? 'there';

  // Real team membership — GET /teams already scopes to "my teams" for members.
  useEffect(() => {
    if (teamsStatus === 'idle') dispatch(fetchTeams());
  }, [dispatch, teamsStatus]);

  const myTeams = useMemo(
    () => (isAdmin ? teams : teams.filter((t) => user && t.memberIds.includes(user.id))),
    [teams, isAdmin, user],
  );

  const teamsLoading = teamsStatus === 'idle' || teamsStatus === 'loading';
  const teamsFailed = teamsStatus === 'error';
  const hasTeam = isAdmin || myTeams.length > 0;

  const goHome = () => navigate(isAdmin ? '/overview' : '/me', { replace: true });

  /** Permanent completion — team members with a team, and admins. */
  const finish = async () => {
    setCompleting(true);
    setError(null);
    try {
      const updated = await usersApi.completeOnboarding();
      dispatch(setCurrentUser(toAuthUser(updated)));
      goHome();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not finish onboarding — try again.');
      setCompleting(false);
    }
  };

  /** Teamless skip — session-only, so the wizard returns next sign-in. */
  const skipForNow = () => {
    dispatch(dismissOnboarding());
    goHome();
  };

  /**
   * Step-1 shortcuts (Open Integrations / Open Teams) need the same
   * gate-clearing as finish/skip before navigating — every route is wrapped
   * in a ProtectedRoute that bounces back to /onboarding until it's either
   * completed or dismissed, so a bare `navigate()` here would just redirect
   * straight back.
   */
  const openTool = async (path: string) => {
    if (hasTeam) {
      setCompleting(true);
      setError(null);
      try {
        const updated = await usersApi.completeOnboarding();
        dispatch(setCurrentUser(toAuthUser(updated)));
        navigate(path);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not finish onboarding — try again.');
        setCompleting(false);
      }
    } else {
      dispatch(dismissOnboarding());
      navigate(path);
    }
  };

  return (
    <div className="app-bg grid min-h-screen place-items-center px-4 py-10">
      <div className="flex w-full max-w-xl flex-col gap-6">
        {/* Brand + sign out — no TopBar on this page, but someone stuck here
            (e.g. signed in as the wrong account) still needs a way out. */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BrandMark
              alt="Ropeteam"
              width={34}
              height={34}
              className="block rounded-[9px]"
            />
            <span className="text-[19px] font-semibold tracking-[-0.02em] text-text-primary">
              ropeteam
            </span>
          </div>
          <button
            type="button"
            onClick={() => setConfirmSignOut(true)}
            className="flex items-center gap-1.5 text-sm text-text-muted transition-colors hover:text-text-primary"
          >
            <LogOut size={14} />
            Sign out
          </button>
        </div>

        {/* Card — same surface as the auth screens */}
        <div className="rounded-[15px] border border-white/10 bg-white/[0.03] p-8 shadow-[0_24px_60px_rgba(0,0,0,0.45)]">
        {/* Header */}
        <div className="mb-6">
          <p className="eyebrow">Welcome to Ropeteam</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-[-0.02em] text-text-primary">
            Hey {firstName}.
          </h1>
          <p className="mt-2 text-sm leading-normal text-text-secondary">
            One quick thing and your twin can start working for you.
          </p>
        </div>

        <div className="flex flex-col gap-4">
          {/* Step 1 — teams (admin only; members go straight to team status below) */}
          {isAdmin && (
            <StepCard
              icon={Users}
              title="Set up your teams (optional)"
              body="Assign people to teams — or skip; you can do this anytime from the Teams page."
              action={
                <button
                  type="button"
                  onClick={() => openTool('/teams')}
                  disabled={completing || teamsLoading}
                  className="inline-flex h-9 shrink-0 items-center justify-center rounded-[10px] border border-white/10 bg-white/5 px-3.5 text-[13px] font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Open Teams
                  <ArrowRight size={14} className="ml-1.5" />
                </button>
              }
            />
          )}

          {/* Team assignment status (from the real teams store) — members
              only. Admins always pass onboarding regardless of team status
              (see hasTeam below) and the zero-teams copy here ("contact your
              manager to add you to a team") is written for a member waiting
              to be staffed — it doesn't apply to an admin, who'd use the
              "Create your teams" card above instead. */}
          {!isAdmin && (
            <div className="rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
              <div className="flex items-start gap-3.5">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-primary-border bg-primary-bg text-primary-light">
                  <UserSearch size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="n-p2 font-medium text-text-primary">Your team</h2>
                  {teamsLoading ? (
                    <p className="mt-1 flex items-center gap-2 text-sm text-text-secondary">
                      <Loader2 size={14} className="animate-spin" />
                      Checking your team assignment…
                    </p>
                  ) : teamsFailed ? (
                    <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-error">
                      Couldn’t check your team assignment{teamsError ? ` — ${teamsError}` : ''}.
                      <button
                        type="button"
                        onClick={() => dispatch(fetchTeams())}
                        className="text-sm font-medium text-primary-light hover:underline"
                      >
                        Retry
                      </button>
                    </p>
                  ) : myTeams.length > 0 ? (
                    <>
                      <p className="mt-1 text-sm text-text-secondary">
                        You've been added to {myTeams.length === 1 ? 'this team' : 'these teams'} — switch scope anytime from the top bar.
                      </p>
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {myTeams.map((t) => {
                          const isManager = t.members.some((m) => m.userId === user?.id && m.role === 'manager');
                          return (
                            <span
                              key={t.id}
                              className="rounded-full border border-primary-border bg-primary-bg px-2.5 py-1 text-xs font-medium text-primary-light"
                            >
                              {t.name}
                              {isManager && ' · manager'}
                            </span>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <p className="mt-1 text-sm text-text-secondary">
                      No team assigned yet — please contact your manager to add you to a team.
                      You'll see it here the next time you sign in.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {error && (
            <p className="rounded-xl border border-error-border bg-error-bg px-4 py-3 text-sm text-error">
              {error}
            </p>
          )}

          {/* Finish / skip.
              With a team (or as admin): both buttons complete permanently.
              Teamless: only a session-scoped skip — the wizard returns next
              sign-in until they've been assigned to a team. */}
          {hasTeam ? (
            <div className="mt-2 flex flex-col gap-2">
              <button
                type="button"
                onClick={finish}
                disabled={completing || teamsLoading}
                className="flex w-full items-center justify-center rounded-xl bg-primary py-[13px] text-sm font-semibold text-[var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {completing ? (
                  <Loader2 size={16} className="mr-2 animate-spin" />
                ) : (
                  <CheckCircle2 size={16} className="mr-2" />
                )}
                Get started
              </button>
              <button
                type="button"
                onClick={finish}
                disabled={completing || teamsLoading}
                className="text-sm text-text-muted transition-colors hover:text-text-primary"
              >
                Skip for now
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={skipForNow}
              disabled={teamsLoading}
              className="mt-2 flex w-full items-center justify-center rounded-xl border border-white/10 bg-white/5 py-[13px] text-sm font-semibold text-text-primary transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-60"
            >
              Skip for now
            </button>
          )}
        </div>
        </div>
      </div>

      {confirmSignOut && (
        <ConfirmDialog
          title="Sign out?"
          message="You'll be returned to the login screen and need to sign in again to continue."
          confirmLabel="Sign out"
          confirmIcon={LogOut}
          onConfirm={signOut}
          onClose={() => setConfirmSignOut(false)}
        />
      )}
    </div>
  );
};

/* ------------------------------------------------------------- StepCard ---- */

interface StepCardProps {
  icon: typeof Users;
  title: string;
  body: string;
  action: React.ReactNode;
}

const StepCard: React.FC<StepCardProps> = ({ icon: Icon, title, body, action }) => (
  <div className="rounded-2xl border border-white/10 bg-white/5 p-5 md:p-6">
    <div className="flex items-start justify-between gap-4">
      <div className="flex items-start gap-3.5">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-primary-border bg-primary-bg text-primary-light">
          <Icon size={18} />
        </span>
        <div className="min-w-0">
          <h2 className="n-p2 font-medium text-text-primary">{title}</h2>
          <p className="mt-1 text-sm text-text-secondary">{body}</p>
        </div>
      </div>
      {action}
    </div>
  </div>
);

export default Onboarding;
