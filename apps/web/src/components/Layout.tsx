import { Code2, MessageSquare, Moon, Settings, Sun, UserRound } from 'lucide-react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { Brand, BrandMark } from './Brand';
import { useApp } from '../state/AppContext';

function RailLink({ to, icon: Icon, label }: { to: string; icon: typeof MessageSquare; label: string }) {
  return (
    <NavLink to={to} className={({ isActive }) => `rail-link ${isActive ? 'rail-link--active' : ''}`}>
      <Icon size={19} strokeWidth={1.9} />
      <span>{label}</span>
    </NavLink>
  );
}

export function Layout() {
  const { user, resolvedTheme, setTheme, authConfig } = useApp();
  const location = useLocation();

  return (
    <div className="app-shell">
      <aside className="rail">
        <div className="rail-brand">
          <Brand />
          <div className="rail-brand-mobile">
            <BrandMark size={30} />
          </div>
        </div>

        <nav className="rail-nav" aria-label="Основная навигация">
          <RailLink to="/chat" icon={MessageSquare} label="Chat" />
          <RailLink to="/code" icon={Code2} label="Code" />
          <RailLink to="/settings" icon={Settings} label="Settings" />
        </nav>

        <div className="rail-bottom">
          {authConfig?.mockProvider && (
            <span className="rail-demo" title="В пуле есть локальные demo-модели">
              DEMO
            </span>
          )}
          <button
            className="rail-icon-button"
            onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            title={resolvedTheme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
            aria-label={resolvedTheme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}
          >
            {resolvedTheme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
          </button>
          <NavLink to="/settings" className="rail-user" title={user?.name ?? 'Профиль'}>
            {user?.avatarUrl ? <img src={user.avatarUrl} alt="" /> : <UserRound size={17} />}
            <span className="rail-user-name">{user?.name?.split(' ')[0] ?? 'Pilot'}</span>
          </NavLink>
        </div>
      </aside>

      <main className={`stage stage--${location.pathname.startsWith('/code') ? 'code' : location.pathname.startsWith('/settings') ? 'settings' : 'chat'}`}>
        <Outlet />
      </main>
    </div>
  );
}
