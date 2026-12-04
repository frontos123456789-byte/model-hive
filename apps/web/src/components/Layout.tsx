import { Outlet } from 'react-router-dom';
import { AppSidebar } from './AppSidebar';
import { Shortcuts } from './Shortcuts';

export function Layout() {
  return (
    <div className="app-shell">
      <AppSidebar />
      <main className="stage">
        <Outlet />
      </main>
      <Shortcuts />
    </div>
  );
}
