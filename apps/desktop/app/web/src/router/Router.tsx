import React, { Suspense } from 'react';
import { Routes, Route } from 'react-router-dom';
import { MainLayout } from '@components/Layout';
import { PageLoader } from '@components/Feedback';

const TeamView = React.lazy(() => import('@pages/TeamView'));
const MyDashboard = React.lazy(() => import('@pages/MyDashboard'));
const NotFound = React.lazy(() => import('@pages/NotFound'));

export const AppRouter: React.FC = () => (
  <Suspense fallback={<PageLoader />}>
    <Routes>
      <Route element={<MainLayout />}>
        <Route path="/" element={<TeamView />} />
        <Route path="/me" element={<MyDashboard />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  </Suspense>
);

export default AppRouter;
