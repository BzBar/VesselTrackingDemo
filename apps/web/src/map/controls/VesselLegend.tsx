import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { subscribeLiveAssets } from '../../features/tracks/assets.ts';
import { useVesselTypeLookup } from '../../features/vesselTypes/api.ts';
import { SYMBOL_PATHS } from '../../features/vesselTypes/symbols.ts';

// Legend of the vessel types on the map now. Re-renders only when the set of type codes
// changes, not on every position update.
export function VesselLegend() {
  const { t } = useTranslation('map');
  const types = useVesselTypeLookup();
  const [codes, setCodes] = useState<number[]>([]);
  useEffect(
    () =>
      subscribeLiveAssets((assets) => {
        const seen = new Set<number>();
        for (const a of assets) if (a.domain === 'vessel' && a.vesselType) seen.add(a.vesselType);
        const next = [...seen].sort((x, y) => x - y);
        setCodes((prev) => (prev.join() === next.join() ? prev : next));
      }),
    [],
  );
  const entries = useMemo(() => [...new Set(codes.flatMap((c) => types[c] ?? []))], [codes, types]);
  if (entries.length === 0) return null;
  return (
    <section
      aria-label={t('legend.title')}
      className="absolute bottom-14 left-3 z-[450] glass rounded-xl px-3 py-2 text-xs"
    >
      <ul className="space-y-1 text-slate-800 dark:text-slate-200">
        {entries.map((rule) => (
          <li key={rule.id} className="flex items-center gap-2">
            <svg aria-hidden viewBox="0 0 36 36" className="w-4 h-4 shrink-0">
              <path d={SYMBOL_PATHS[rule.symbol]} fill={rule.colour} stroke="#64748b" />
            </svg>
            <span>{rule.name}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
