import { useEffect } from 'react';
import App from './App.tsx';
import { useMe } from './api/auth.ts';
import { LoginPage } from './components/LoginPage.tsx';
import { applyLocale } from './i18n/index.ts';

// Signed-out users get the login page only: App (map, data fetches) never mounts.
export function Root() {
  const me = useMe();
  const serverLocale = me.data?.locale;
  useEffect(() => applyLocale(serverLocale), [serverLocale]); // the user's saved choice wins
  if (me.isPending) return null;
  return me.data ? <App me={me.data} /> : <LoginPage />;
}
