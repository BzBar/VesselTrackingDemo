import { useState } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useLogin } from '../api/auth.ts';
import { ApiError } from '../api/client.ts';
import { LanguageSwitcher } from '../features/layout/LanguageSwitcher.tsx';
import i18n from '../i18n/index.ts';

const INPUT =
  'w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:focus:ring-cyan-500';
const LABEL = 'block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1';

function loginError(err: unknown): string {
  if (err instanceof ApiError && err.status === 429) {
    return err.retryAfter
      ? i18n.t('login.tooMany', { seconds: err.retryAfter })
      : i18n.t('login.tooManyLater');
  }
  if (err instanceof ApiError && err.status === 401) return i18n.t('login.invalid');
  return i18n.t('login.failed');
}

export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const login = useLogin();
  const { t } = useTranslation();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    login.mutate({ email, password }, { onError: () => setPassword('') });
  };

  return (
    <main className="dark min-h-screen w-screen flex items-center justify-center bg-[#090E1A] text-slate-100 p-5">
      <div className="w-full max-w-sm rounded-md border border-slate-800 bg-[#0F172A] p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-md bg-cyan-500/10 text-cyan-400 shrink-0">
            <Lock className="w-4 h-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-sm font-semibold text-slate-100 font-[var(--font-display)]">
              {t('appName')}
            </h1>
            <p className="mt-1 text-xs text-slate-400 leading-relaxed">{t('login.intro')}</p>
          </div>
          <LanguageSwitcher
            signedIn={false}
            className="shrink-0 px-1.5 py-1 text-xs rounded-md border border-slate-700 bg-[#090E1A] text-slate-200"
          />
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label htmlFor="login-email" className={LABEL}>
              {t('login.email')}
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className={INPUT}
            />
          </div>
          <div>
            <label htmlFor="login-password" className={LABEL}>
              {t('login.password')}
            </label>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={INPUT}
            />
          </div>

          {login.isError && (
            <div
              role="alert"
              className="p-2.5 rounded-md text-xs bg-rose-950/30 border border-rose-800 text-rose-300"
            >
              {loginError(login.error)}
            </div>
          )}

          <button
            type="submit"
            disabled={login.isPending}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-cyan-500 text-slate-950 hover:bg-cyan-400 disabled:opacity-50 transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {login.isPending ? t('login.pending') : t('login.submit')}
          </button>
        </form>
      </div>
    </main>
  );
}
