import React, { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { TopNav } from './TopNav';
import { TwinAsk } from '@components/Twin';
import { useTeam } from '@hooks/apiHooks';

export const MainLayout: React.FC = () => {
  const { data: snapshot } = useTeam();
  const [twinOpen, setTwinOpen] = useState(false);

  return (
    <div className="napster-bg min-h-screen">
      <div className="max-w-[1180px] mx-auto px-6 py-7 pb-16">
        <TopNav onAskTwin={() => setTwinOpen(true)} />
        <Outlet />
      </div>
      {twinOpen && snapshot && <TwinAsk snapshot={snapshot} onClose={() => setTwinOpen(false)} />}
    </div>
  );
};

export default MainLayout;
