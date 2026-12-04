import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider, useApp } from './state/AppContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Splash } from './components/Splash';
import { Layout } from './components/Layout';
import { Toasts } from './components/Toasts';
import { LoginPage } from './pages/LoginPage';

const ChatPage = lazy(() => import('./pages/ChatPage').then((module) => ({ default: module.ChatPage })));
const CodePage = lazy(() => import('./pages/CodePage').then((module) => ({ default: module.CodePage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })));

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
        <Route
          path="/chat"
          element={
            <Suspense fallback={<Splash label="Открываем чат" />}>
              <ChatPage />
            </Suspense>
          }
        />
        <Route
          path="/chat/:id"
          element={
            <Suspense fallback={<Splash label="Открываем чат" />}>
              <ChatPage />
            </Suspense>
          }
        />
        <Route
          path="/code"
          element={
            <Suspense fallback={<Splash label="Открываем режим кода" />}>
              <CodePage />
            </Suspense>
          }
        />
        <Route
          path="/code/:id"
          element={
            <Suspense fallback={<Splash label="Открываем режим кода" />}>
              <CodePage />
            </Suspense>
          }
        />
        <Route
          path="/settings"
          element={
            <Suspense fallback={<Splash label="Открываем настройки" />}>
              <SettingsPage />
            </Suspense>
          }
        />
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
