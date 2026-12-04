import {useState} from 'react';
import {Eye, EyeOff, KeyRound, Lock, ShieldCheck} from 'lucide-react';
import type {WorkspaceTab} from '../types/tracking.ts';

interface AdminGatePanelProps {
  targetTab: WorkspaceTab;
  adminMode: 'unclaimed' | 'claimed' | 'env';
  onSubmitPasscode: (passcode: string, isInitialClaim: boolean) => Promise<void>;
  onReturnToOperations: () => void;
}

const TAB_LABELS: Record<WorkspaceTab, string> = {
  operations: 'Live Operations',
  geofences: 'Geofences & Rules',
  gis: 'GIS & Basemaps',
  adapters: 'API Adapters',
};

export function AdminGatePanel({
  targetTab,
  adminMode,
  onSubmitPasscode,
  onReturnToOperations,
}: AdminGatePanelProps) {
  const [passcode, setPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isClaimMode = adminMode === 'unclaimed';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcode.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await onSubmitPasscode(passcode, isClaimMode);
      setPasscode('');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to verify Admin passcode.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto ops-scroll p-5 flex flex-col justify-center">
      <div className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090E1A] p-5 space-y-4">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded-md bg-sky-600/10 dark:bg-cyan-500/10 text-sky-600 dark:text-cyan-400 shrink-0">
            {isClaimMode ? (
              <KeyRound className="w-4 h-4" />
            ) : (
              <Lock className="w-4 h-4" />
            )}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
              {isClaimMode
                ? 'Initialize Admin Passcode'
                : 'Admin Authentication Required'}
            </h3>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {TAB_LABELS[targetTab]} is restricted to Admin users.{' '}
              {isClaimMode
                ? 'No ADMIN_PASSCODE secret is configured yet—set your Admin passcode once to unlock and protect Admin tools.'
                : 'Enter the Admin passcode to unlock Geofences & Rules, GIS & Basemaps, and API Adapters.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="admin-passcode-input"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              {isClaimMode ? 'New Admin Passcode' : 'Admin Passcode'}
            </label>
            <div className="relative">
              <input
                id="admin-passcode-input"
                type={showPasscode ? 'text' : 'password'}
                required
                minLength={4}
                autoComplete={isClaimMode ? 'new-password' : 'current-password'}
                placeholder="Enter admin passcode"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                className="w-full pl-3 pr-9 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:focus:ring-cyan-500"
              />
              <button
                type="button"
                onClick={() => setShowPasscode((v) => !v)}
                aria-label={showPasscode ? 'Hide passcode' : 'Show passcode'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                {showPasscode ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-md text-xs bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || passcode.trim().length < 4}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-50 transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            {busy
              ? 'Verifying...'
              : isClaimMode
                ? 'Set Passcode & Unlock'
                : 'Unlock Admin Tools'}
          </button>
        </form>

        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span>Live Operations remains open</span>
          <button
            type="button"
            onClick={onReturnToOperations}
            className="font-medium text-sky-600 dark:text-cyan-400 hover:underline"
          >
            Return to Roster
          </button>
        </div>
      </div>
    </div>
  );
}
