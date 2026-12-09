import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { clearFleets, toggleFleet, useFleetFilter } from '../../stores/fleetFilter.ts';
import { useDropdown } from '../../map/controls/useDropdown.ts';
import { fleetsQuery } from './api.ts';

// Multi-select of fleets (checkbox popover): none ticked shows every vessel.
export function FleetPicker() {
  const { t } = useTranslation('ops');
  const { open, setOpen, ref } = useDropdown();
  const fleets = useQuery(fleetsQuery).data ?? [];
  const ids = useFleetFilter((s) => s.fleetIds);
  const chosen = fleets.filter((f) => ids.includes(f.id));
  const label =
    chosen.length === 0
      ? t('allFleets')
      : chosen.length === 1
        ? chosen[0].name
        : t('fleetsChosen', { count: chosen.length });
  return (
    <div ref={ref} className="relative flex-1 min-w-0">
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={t('fleetFilter')}
        onClick={() => setOpen(!open)}
        className="w-full flex items-center justify-between gap-1 px-2 py-1.5 text-[11px] rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-dark-canvas text-slate-800 dark:text-slate-200"
      >
        <span className="truncate">{label}</span>
        <ChevronDown aria-hidden className="w-3 h-3 shrink-0" />
      </button>
      {open && (
        <div
          role="group"
          aria-label={t('fleetFilter')}
          className="absolute z-30 left-0 right-0 mt-1 max-h-56 overflow-y-auto ops-scroll rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-dark-panel shadow-lg p-1 text-[11px] text-slate-800 dark:text-slate-200"
        >
          {fleets.length === 0 && (
            <p className="px-2 py-1.5 text-slate-600 dark:text-slate-400">{t('noFleets')}</p>
          )}
          {fleets.map((f) => (
            <label
              key={f.id}
              className="flex items-center gap-2 px-2 py-1 rounded hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
            >
              <input
                type="checkbox"
                checked={ids.includes(f.id)}
                onChange={() => toggleFleet(f.id)}
              />
              <span className="truncate flex-1">{f.name}</span>
              <span className="font-mono tabular-nums text-slate-500">{f.mmsis.length}</span>
            </label>
          ))}
          {ids.length > 0 && (
            <button
              type="button"
              onClick={clearFleets}
              className="w-full text-left px-2 py-1 mt-1 border-t border-slate-200 dark:border-white/10 text-sky-700 dark:text-cyan-300 hover:underline"
            >
              {t('clearFleets')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
