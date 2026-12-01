import { Outlet } from 'react-router-dom';
import { AppSidebar } from './AppSidebar';

export function Layout() {
  return (
    <div className="app-shell">
      <AppSidebar />
      <main className="stage">
        <Outlet />
      </main>
    </div>
  );
}
