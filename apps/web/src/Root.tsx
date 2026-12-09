import App from './App.tsx';
import { useMe } from './api/auth.ts';
import { LoginPage } from './components/LoginPage.tsx';

// Signed-out users get the login page only: App (map, data fetches) never mounts.
export function Root() {
  const me = useMe();
  if (me.isPending) return null;
  return me.data ? <App me={me.data} /> : <LoginPage />;
}
