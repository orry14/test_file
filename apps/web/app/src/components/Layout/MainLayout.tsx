import React, { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { TwinCallOverlay } from '../Call/TwinCallOverlay';
import { PurgePanel } from '../Admin/PurgePanel';
import { useAppSelector } from '@store/store';
import { subscribeChat, closeChatSocket } from '@services/chatSocket';
import { selectShowCheckinAvatar } from '@store/slices/userSlice';

/** Routes that fill the column edge-to-edge (Slack-shaped tools). */
function isWorkspacePath(pathname: string): boolean {
  return pathname === '/chat' || pathname.startsWith('/chat/');
}

/** App shell: fixed left icon rail + sticky top bar + routed content on the accent-washed backdrop. */
export const MainLayout: React.FC = () => {
  // Hidden only for the accounts that operate the companion — see
  // selectShowCheckinAvatar. Every other role, admins included, gets it.
  const showCheckinAvatar = useAppSelector(selectShowCheckinAvatar);
  const { pathname } = useLocation();
  const workspace = isWorkspacePath(pathname);

  // The chat connection lives here, for as long as the app is open.
  //
  // Owned by the Chat page it was torn down on navigation, so presence meant
  // "is looking at Chat right now" — and nobody sits on Chat while they work.
  // An empty subscription from the shell keeps one connection alive; Chat
  // subscribes to the same one for its own events.
  useEffect(() => {
    const unsubscribe = subscribeChat({});
    return () => {
      unsubscribe();
      closeChatSocket();
    };
  }, []);

  return (
    <div className={clsx('app-bg', workspace ? 'h-screen overflow-hidden' : 'min-h-screen')}>
      <Sidebar />
      {/* No left offset below `sm` — the rail is hidden there in favor of the
          bottom tab bar, so reserving its 76px would just leave a dead gap.
          Workspace tools (chat) fill the column with no page gutter — same as
          the desktop `.app-content`. Reading pages keep ~28px side pad like
          desktop `.content`. `pb-20` on mobile clears the fixed bottom bar. */}
      <div
        className={clsx(
          'flex flex-col sm:pl-[76px]',
          workspace ? 'h-full min-h-0' : 'min-h-screen',
        )}
      >
        <TopBar />
        <main
          className={clsx(
            'flex min-h-0 flex-1 flex-col',
            workspace
              ? 'p-0 pb-[calc(4.25rem+env(safe-area-inset-bottom,0px))] sm:pb-0'
              : 'px-4 pb-20 pt-6 sm:px-7 sm:pb-16',
          )}
        >
          <Outlet />
        </main>
      </div>
      {/* Fixed bottom-right, OUTSIDE the router outlet so an active twin call
          survives page navigation. */}
      {showCheckinAvatar && <TwinCallOverlay />}
      {/* Admin maintenance tool — no nav entry, opens on ⌘⇧K. */}
      <PurgePanel />
    </div>
  );
};
