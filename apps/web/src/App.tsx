import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router-dom';
import { AppProvider, useApp } from './state/AppContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Splash } from './components/Splash';
import { Layout } from './components/Layout';
import { Toasts } from './components/Toasts';
import { LoginPage } from './pages/LoginPage';
import { ChatPage } from './pages/ChatPage';
import { CodePage } from './pages/CodePage';
import { SettingsPage } from './pages/SettingsPage';

function Protected() {
  const { user, loading } = useApp();
  if (loading) return <Splash />;
  if (!user) return <Navigate to="/login" replace />;
  return <Layout />;
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<Protected />}>
        <Route path="/" element={<Navigate to="/chat" replace />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/chat/:id" element={<ChatPage />} />
        <Route path="/code" element={<CodePage />} />
        <Route path="/code/:id" element={<CodePage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/chat" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <BrowserRouter>
          <div className="app-root">
            <AppRoutes />
            <Toasts />
          </div>
        </BrowserRouter>
      </AppProvider>
    </ErrorBoundary>
  );
}
