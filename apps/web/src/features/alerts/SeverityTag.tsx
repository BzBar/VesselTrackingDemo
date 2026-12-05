import { AlertTriangle, Info, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AlertSeverity } from '../../types/tracking.ts';

export function SeverityTag({ severity }: { severity: AlertSeverity }) {
  const { t } = useTranslation('ops');
  if (severity === 'critical') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
        <ShieldAlert aria-hidden className="w-3.5 h-3.5" />
        {t('severity.critical')}
      </span>
    );
  }
  if (severity === 'warning') {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
        <AlertTriangle aria-hidden className="w-3.5 h-3.5" />
        {t('severity.warning')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400">
      <Info aria-hidden className="w-3.5 h-3.5" />
      {t('severity.info')}
    </span>
  );
}
