import React from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { TwinCallOverlay } from '../Call/TwinCallOverlay';
import { PurgePanel } from '../Admin/PurgePanel';
import { useAppSelector } from '@store/store';
import { selectShowCheckinAvatar } from '@store/slices/userSlice';

/** App shell: fixed left icon rail + sticky top bar + routed content on the accent-washed backdrop. */
export const MainLayout: React.FC = () => {
  // Hidden only for the accounts that operate the companion — see
  // selectShowCheckinAvatar. Every other role, admins included, gets it.
  const showCheckinAvatar = useAppSelector(selectShowCheckinAvatar);
  return (
    <div className="app-bg min-h-screen">
      <Sidebar />
      {/* No left offset below `sm` — the rail is hidden there in favor of the
          bottom tab bar, so reserving its 76px would just leave a dead gap.
          `pb-20` on mobile clears that fixed bottom bar instead.
          Content fills the column (no max-width center): same idea as the
          desktop app and Slack — the rail + top bar frame a full workspace. */}
      <div className="flex min-h-screen flex-col sm:pl-[76px]">
        <TopBar />
        <main className="flex min-h-0 flex-1 flex-col px-4 pb-20 pt-6 sm:px-5 sm:pb-16 md:px-8">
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
