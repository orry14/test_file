import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import {
  Bell,
  CheckCheck,
  AlertTriangle,
  UserPlus,
  CheckCircle2,
  MessageSquare,
  Sparkles,
  ClipboardList,
  Inbox,
} from 'lucide-react';
import { useAppDispatch, useAppSelector } from '@store/store';
import { selectIsAdmin, selectCurrentUser } from '@store/slices/userSlice';
import { selectIsDemo } from '@store/slices/appMetaSlice';
import {
  fetchNotifications,
  fetchUnreadCount,
  markAllNotificationsRead,
  markNotificationRead,
  notificationArrived,
  selectNotifications,
  selectNotificationsStatus,
  selectUnreadCount,
} from '@store/slices/notificationsSlice';
import { subscribeChat } from '@services/chatSocket';
import type { ApiNotification, ApiNotificationKind } from '@services/api';

/* ------------------------------------------------------------ types ------ */

type Tone = 'primary' | 'warning' | 'success' | 'info';

/** The unified row the dropdown renders — fed by demo fixtures OR the API. */
interface BellItem {
  id: string;
  icon: LucideIcon;
  tone: Tone;
  title: string;
  body: string;
  /** Relative time label, e.g. "12m ago". */
  time: string;
  unread: boolean;
  /** Deep link to the origin (real notifications only). */
  link?: string;
}

const TONE: Record<Tone, { color: string; bg: string; border: string }> = {
  primary: { color: 'var(--color-primary)', bg: 'var(--color-primary-bg)', border: 'var(--color-primary-border)' },
  warning: { color: 'var(--color-accent-amber)', bg: 'var(--color-accent-amber-bg)', border: 'var(--color-accent-amber-border)' },
  success: { color: 'var(--color-success)', bg: 'var(--color-success-bg)', border: 'var(--color-success-border)' },
  info: { color: 'var(--color-accent-indigo)', bg: 'var(--color-accent-indigo-bg)', border: 'var(--color-accent-indigo-border)' },
};

/* ----------------------------------------------- real: kind → icon ------- */

/** One icon per backend notification kind. Tone comes from the API itself. */
const KIND_ICON: Record<ApiNotificationKind, LucideIcon> = {
  task_assigned: ClipboardList,
  task_blocked: AlertTriangle,
  task_submitted: Inbox,
  task_done: CheckCircle2,
  task_deadline: AlertTriangle,
  session_reply: MessageSquare,
  mention: MessageSquare,
  twin_nudge: Sparkles,
  checkin_recorded: CheckCircle2,
  added_to_team: UserPlus,
  integration_status: AlertTriangle,
  member_joined: UserPlus,
  join_request: UserPlus,
  checkins_summary: CheckCircle2,
};

/** Compact relative-time label from an ISO timestamp. */
const relativeTime = (iso: string): string => {
  const then = new Date(iso).getTime();
  const diffMin = Math.max(0, Math.floor((Date.now() - then) / 60_000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Yesterday';
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};

const toBellItem = (n: ApiNotification): BellItem => ({
  id: n.id,
  icon: KIND_ICON[n.kind] ?? Bell,
  tone: n.tone,
  title: n.title,
  body: n.body,
  time: relativeTime(n.createdAt),
  unread: !n.read,
  link: n.link,
});

/* ------------------------------------------------------- dummy data ------ */

/** What an admin (team lead) would see — team-wide activity. DEMO ONLY. */
const ADMIN_NOTIFICATIONS: BellItem[] = [
  {
    id: 'a1',
    icon: AlertTriangle,
    tone: 'warning',
    title: 'Aya Sato is blocked',
    body: 'Flagged “waiting on API keys” for 2 days on Atlas Team.',
    time: '12m ago',
    unread: true,
  },
  {
    id: 'a2',
    icon: UserPlus,
    tone: 'success',
    title: 'Invite accepted',
    body: 'Marcus Lee joined and completed onboarding.',
    time: '1h ago',
    unread: true,
  },
  {
    id: 'a3',
    icon: CheckCircle2,
    tone: 'info',
    title: 'Daily check-ins complete',
    body: '9 of 10 members checked in with their twin today.',
    time: '3h ago',
    unread: true,
  },
  {
    id: 'a4',
    icon: MessageSquare,
    tone: 'primary',
    title: 'New check-in summary',
    body: 'Growth team shipped 4 PRs — momentum is up week over week.',
    time: 'Yesterday',
    unread: false,
  },
];

/** What a member would see — their own work + nudges. DEMO ONLY. */
const MEMBER_NOTIFICATIONS: BellItem[] = [
  {
    id: 'm1',
    icon: ClipboardList,
    tone: 'primary',
    title: 'New action item',
    body: '“Review the auth guard PR” was added to your day.',
    time: '8m ago',
    unread: true,
  },
  {
    id: 'm2',
    icon: Sparkles,
    tone: 'info',
    title: 'Your twin has a nudge',
    body: 'You have 3 open items — want to plan your day?',
    time: '40m ago',
    unread: true,
  },
  {
    id: 'm3',
    icon: MessageSquare,
    tone: 'success',
    title: 'Edo mentioned you',
    body: '“Nice work on the Teams page” in the Atlas Team check-in.',
    time: '2h ago',
    unread: false,
  },
  {
    id: 'm4',
    icon: CheckCircle2,
    tone: 'success',
    title: 'Check-in recorded',
    body: 'Your twin logged today’s progress. Streak: 5 days.',
    time: 'Yesterday',
    unread: false,
  },
];

/* --------------------------------------------------------- component ----- */

/** The stream delivers the badge now; this poll only catches a dead stream. */
const POLL_MS = 300_000;

/**
 * Notification bell for the TopBar — sits beside the theme toggle. Role-aware:
 * admins see team-wide activity, members see their own items.
 *
 * Two data sources, chosen by mode:
 * - **demo** — the invented fixtures above (fictional people/teams). Kept local
 *   to the component; never hits the API.
 * - **real** — the notifications backend. The unread badge polls
 *   `/notifications/unread-count`; the full list loads when the dropdown opens.
 *   Clicking a row marks it read and follows its deep link.
 */
export const NotificationBell: React.FC = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const isAdmin = useAppSelector(selectIsAdmin);
  const isDemo = useAppSelector(selectIsDemo);
  const currentUser = useAppSelector(selectCurrentUser);

  // Real-mode state comes from the slice; demo-mode state stays local.
  const realItems = useAppSelector(selectNotifications);
  const realUnread = useAppSelector(selectUnreadCount);
  const realStatus = useAppSelector(selectNotificationsStatus);

  const demoSeed = (): BellItem[] =>
    isAdmin ? ADMIN_NOTIFICATIONS : MEMBER_NOTIFICATIONS;

  const [open, setOpen] = useState(false);
  const [demoItems, setDemoItems] = useState<BellItem[]>(demoSeed);
  const rootRef = useRef<HTMLDivElement>(null);

  // Re-seed demo fixtures when the role changes (a fresh login in the same
  // session) or when the mode resolves — /api/meta answers after first paint.
  useEffect(() => {
    setDemoItems(isAdmin ? ADMIN_NOTIFICATIONS : MEMBER_NOTIFICATIONS);
  }, [isAdmin, isDemo]);

  // Real mode: the badge rides the chat stream — each pushed notification
  // lands in the slice as it happens; a reconnect re-reads the count in case
  // events were missed while the socket was down. The slow poll underneath is
  // only for a stream that dies without saying so.
  useEffect(() => {
    if (isDemo || !currentUser) return;
    dispatch(fetchUnreadCount());
    const unsubscribe = subscribeChat({
      onNotification: (n) => {
        dispatch(notificationArrived(n));
        // A dedupe-resurfaced item may already be in the server's count while
        // absent from the (lazily loaded) list — the cheap count read keeps
        // the badge authoritative instead of guessing.
        dispatch(fetchUnreadCount());
      },
      onReady: () => dispatch(fetchUnreadCount()),
    });
    const id = setInterval(() => dispatch(fetchUnreadCount()), POLL_MS);
    return () => {
      unsubscribe();
      clearInterval(id);
    };
  }, [dispatch, isDemo, currentUser]);

  // Real mode: load the full list whenever the dropdown opens.
  useEffect(() => {
    if (open && !isDemo && currentUser) dispatch(fetchNotifications({ limit: 20 }));
  }, [open, isDemo, currentUser, dispatch]);

  const items: BellItem[] = isDemo ? demoItems : realItems.map(toBellItem);
  const unreadCount = useMemo(
    () => (isDemo ? demoItems.filter((n) => n.unread).length : realUnread),
    [isDemo, demoItems, realUnread],
  );

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const markAllRead = () => {
    if (isDemo) {
      setDemoItems((prev) => prev.map((n) => ({ ...n, unread: false })));
    } else {
      dispatch(markAllNotificationsRead());
    }
  };

  const onItemClick = (item: BellItem) => {
    if (isDemo) {
      setDemoItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, unread: false } : n)));
      return;
    }
    if (item.unread) dispatch(markNotificationRead(item.id));
    if (item.link) {
      setOpen(false);
      navigate(item.link);
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="Notifications"
        aria-haspopup="true"
        aria-expanded={open}
        title="Notifications"
        className="relative grid h-9 w-9 place-items-center rounded-full border border-white/10 bg-white/5 text-text-secondary transition-colors hover:bg-white/10 hover:text-text-primary"
      >
        <Bell size={16} />
        {unreadCount > 0 && (
          <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-[var(--on-accent)] ring-2 ring-surface">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="fixed right-3 top-16 z-40 w-[calc(100vw-1.5rem)] max-w-[22rem] overflow-hidden rounded-2xl border border-white/10 bg-card-elevated shadow-[0_16px_40px_rgba(0,0,0,0.55)] sm:absolute sm:right-0 sm:top-12 sm:w-[22rem]"
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="n-p3-medium text-text-primary">Notifications</span>
              {unreadCount > 0 && (
                <span className="rounded-full bg-primary-bg px-1.5 py-0.5 n-label-regular text-primary-light">
                  {unreadCount} new
                </span>
              )}
            </div>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="flex items-center gap-1 n-label-medium text-primary-light hover:underline"
              >
                <CheckCheck size={13} />
                Mark all read
              </button>
            )}
          </div>

          {/* List */}
          {items.length > 0 ? (
            <ul className="max-h-[24rem] overflow-y-auto">
              {items.map((n) => {
                const t = TONE[n.tone];
                const Icon = n.icon;
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => onItemClick(n)}
                      className="flex w-full items-start gap-3 border-b border-white/[0.04] px-4 py-3 text-left transition-colors last:border-b-0 hover:bg-white/[0.04]"
                    >
                      <span
                        className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg border"
                        style={{ backgroundColor: t.bg, borderColor: t.border, color: t.color }}
                      >
                        <Icon size={15} />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="flex items-center gap-2">
                          <span className="truncate n-p3-medium text-text-primary">{n.title}</span>
                          {n.unread && (
                            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="Unread" />
                          )}
                        </span>
                        <span className="n-label-regular text-text-secondary">{n.body}</span>
                        <span className="mt-0.5 n-label-regular text-text-muted">{n.time}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="px-4 py-10 text-center">
              <Bell className="mx-auto mb-2 text-text-muted" size={22} />
              {!isDemo && realStatus === 'error' ? (
                <>
                  <p className="n-p3 text-text-primary">Couldn’t load notifications.</p>
                  <p className="n-label-regular mt-1 text-text-muted">
                    We’ll retry on the next refresh.
                  </p>
                </>
              ) : (
                <>
                  <p className="n-p3 text-text-primary">You’re all caught up.</p>
                  <p className="n-label-regular mt-1 text-text-muted">No new notifications.</p>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default NotificationBell;
