import React from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { TwinCallOverlay } from '../Call/TwinCallOverlay';
import { PurgePanel } from '../Admin/PurgePanel';
import { useAppSelector } from '@store/store';
import { selectIsAdmin } from '@store/slices/userSlice';

/** App shell: fixed left icon rail + sticky top bar + routed content on the accent-washed backdrop. */
export const MainLayout: React.FC = () => {
  // Twin calls are a member feature and every launcher is already member-only,
  // so for an admin the overlay could only ever sit idle — don't mount it.
  const isAdmin = useAppSelector(selectIsAdmin);
  return (
    <div className="app-bg min-h-screen">
      <Sidebar />
      {/* No left offset below `sm` — the rail is hidden there in favor of the
          bottom tab bar, so reserving its 76px would just leave a dead gap.
          `pb-20` on mobile clears that fixed bottom bar instead. */}
      <div className="sm:pl-[76px]">
        <TopBar />
        <main className="mx-auto max-w-[1240px] px-4 pb-20 pt-6 sm:px-5 sm:pb-16 md:px-8">
          <Outlet />
        </main>
      </div>
      {/* Fixed bottom-right, OUTSIDE the router outlet so an active twin call
          survives page navigation — members only, never admins.
          (ManagerHelpWidget — the floating chat bubble — is intentionally
          unmounted for now; restore it here when the help chat comes back.) */}
      {!isAdmin && <TwinCallOverlay />}
      {/* Admin maintenance tool — no nav entry, opens on ⌘⇧K. */}
      <PurgePanel />
    </div>
  );
};
