import { AlertTriangle, Info, ShieldAlert } from 'lucide-react';
import type { AlertSeverity } from '../../types/tracking.ts';

export function SeverityTag({ severity }: { severity: AlertSeverity }) {
  if (severity === 'critical') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
        <ShieldAlert className="w-3.5 h-3.5" />
        Critical
      </span>
    );
  }
  if (severity === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
        <AlertTriangle className="w-3.5 h-3.5" />
        Warning
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400">
      <Info className="w-3.5 h-3.5" />
      Info
    </span>
  );
}
