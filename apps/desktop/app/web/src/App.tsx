import React from 'react';
import { Provider } from 'react-redux';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { store } from '@store/store';
import { queryClient } from '@services/queryClient';
import { AppRouter } from '@router/Router';

export const App: React.FC = () => (
  <QueryClientProvider client={queryClient}>
    <Provider store={store}>
      <BrowserRouter>
        <AppRouter />
      </BrowserRouter>
    </Provider>
  </QueryClientProvider>
);

export default App;
