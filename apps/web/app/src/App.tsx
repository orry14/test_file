import React from 'react';
import { Provider } from 'react-redux';
import { BrowserRouter } from 'react-router-dom';
import { store } from '@store/store';
import { AppRouter } from '@router/Router';
import { AuthGate } from '@components/Auth/AuthGate';
import { ToastProvider } from '@components/Feedback/ToastProvider';

/**
 * App root. The session is rehydrated from storage inside the user slice
 * (a same-tick snapshot of whatever the server said at login time), then
 * `AuthGate` revalidates it against `GET /api/me` before the router reads
 * role off the store — see AuthGate's doc comment for why that matters.
 */
export const App: React.FC = () => (
  <Provider store={store}>
    <BrowserRouter>
      <ToastProvider>
        <AuthGate>
          <AppRouter />
        </AuthGate>
      </ToastProvider>
    </BrowserRouter>
  </Provider>
);

export default App;
