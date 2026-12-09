import { useQuery } from '@tanstack/react-query';
import { Bell, Search, Ship } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { intlLocale } from '../../i18n/index.ts';
import { focusLocation } from '../../stores/map.ts';
import { selectAsset, useSelection } from '../../stores/selection.ts';
import { trackStore } from '../../stores/tracks.ts';
import type { ReactNode } from 'react';
import type { TrackAsset } from '../../types/tracking.ts';
import { HelicopterIcon } from '../../components/HelicopterIcon.tsx';
import { setActiveOnly, useFleetFilter } from '../../stores/fleetFilter.ts';
import { alertsQuery } from '../alerts/api.ts';
import { BaseStationCard } from '../baseStations/BaseStationCard.tsx';
import { useTrackFilter } from '../fleets/api.ts';
import { FleetPicker } from '../fleets/FleetPicker.tsx';
import { presence } from '../tracks/activity.ts';
import { livePosition, useRoster } from '../tracks/assets.ts';
import { type VesselType, useVesselTypeLookup } from '../vesselTypes/api.ts';
import { SYMBOL_PATHS } from '../vesselTypes/symbols.ts';
import { AlertFeed } from './AlertFeed.tsx';

// Seconds-level age ("12 s ago") without new strings.
function ago(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  const [value, unit]: [number, Intl.RelativeTimeFormatUnit] =
    s < 60
      ? [s, 'second']
      : s < 3600
        ? [Math.round(s / 60), 'minute']
        : [Math.round(s / 3600), 'hour'];
  return new Intl.RelativeTimeFormat(intlLocale(), { numeric: 'auto', style: 'short' }).format(
    -value,
    unit,
  );
}

function Kpi({
  icon,
  label,
  value,
  tone,
}: {
  icon: ReactNode;
  label: string;
  value: number;
  tone: string;
}) {
  return (
    <div className="flex-1 min-w-0 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/[0.03] p-2.5">
      <div className="flex items-center justify-between gap-1">
        <span className="text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
          {value}
        </span>
        <span className={`w-6 h-6 rounded-md flex items-center justify-center ${tone}`}>
          {icon}
        </span>
      </div>
      <div className="mt-0.5 text-[11px] leading-tight text-slate-600 dark:text-slate-400">
        {label}
      </div>
    </div>
  );
}

// One roster row. Memoised: it re-renders when its asset snapshot changes (every few seconds),
// not per position message.
const AssetRow = memo(function AssetRow({
  asset,
  selected,
  type,
  now,
  ghost,
}: {
  asset: TrackAsset;
  selected: boolean;
  type?: VesselType;
  now: number;
  ghost: boolean;
}) {
  const { t } = useTranslation('ops');
  return (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      onClick={() => {
        selectAsset(asset.id);
        // The roster has no live positions: fly to where the asset is now.
        const [lat, lon] = livePosition(asset);
        focusLocation(lat, lon, 9);
      }}
      className={`w-full text-left pl-3 pr-3.5 py-2 flex items-center gap-3 border-l-2 ${
        selected
          ? 'border-sky-600 dark:border-cyan-400 bg-sky-50 dark:bg-cyan-400/10'
          : 'border-transparent hover:bg-slate-50 dark:hover:bg-white/5'
      } ${ghost ? 'opacity-55' : ''}`}
    >
      <span className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-white/5 flex items-center justify-center shrink-0">
        {asset.domain === 'helicopter' ? (
          <HelicopterIcon className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
        ) : type ? (
          <svg aria-hidden viewBox="0 0 36 36" className="w-4.5 h-4.5">
            <path
              d={SYMBOL_PATHS[type.symbol]}
              fill={ghost ? 'none' : type.colour}
              stroke={ghost ? type.colour : '#64748b'}
              strokeWidth={ghost ? 2 : 1}
            />
          </svg>
        ) : (
          <Ship aria-hidden className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-slate-900 dark:text-slate-100 truncate">
          {asset.name}
        </span>
        <span className="block text-[11px] text-slate-600 dark:text-slate-400 font-mono tabular-nums truncate">
          {`${asset.speedKts.toFixed(1)} kn · `}
          {String(Math.round(asset.headingDeg) % 360).padStart(3, '0')}°
          {asset.ts !== undefined && (
            <span title={ghost ? t('stale') : t('lastSeen', { when: ago(asset.ts, now) })}>
              {' · '}
              {ago(asset.ts, now)}
            </span>
          )}
        </span>
      </span>
    </button>
  );
});

// Live Operations: KPIs, filters, fleet roster and the alert feed. Reads the roster, never live
// positions, so a track update does not re-render it.
export function OperationsTab({
  canViewAlerts,
  canHandleAlerts,
}: {
  canViewAlerts: boolean;
  canHandleAlerts: boolean;
}) {
  const { t } = useTranslation('ops');
  const assets = useRoster();
  const selectedAssetId = useSelection((s) => s.selectedAssetId);
  const [searchQuery, setSearchQuery] = useState('');
  const [domainFilter, setDomainFilter] = useState<'all' | 'vessel' | 'helicopter'>('all');
  const filter = useTrackFilter();
  const activeOnly = useFleetFilter((s) => s.activeOnly);

  const types = useVesselTypeLookup();
  const openAlerts = (useQuery({ ...alertsQuery, enabled: canViewAlerts }).data ?? []).filter(
    (a) => a.status === 'open',
  ).length;
  // Row speed / heading / age come from live positions, sampled every 5 s so the list stays calm.
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setTick(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);
  const live = new Map(trackStore.getState().assets.map((a) => [a.id, a]));

  // Fleets and the Active checkbox decide what the map draws; the list and the counts follow.
  const ghosts = new Set<string>();
  const shown = assets.filter((a) => {
    const how = presence(live.get(a.id) ?? a, filter, tick);
    if (how === 'ghost') ghosts.add(a.id);
    return how !== null;
  });
  const vesselsCount = shown.filter((a) => a.domain === 'vessel').length;
  const helisCount = shown.filter((a) => a.domain === 'helicopter').length;

  const filteredAssets = shown.filter((asset) => {
    if (domainFilter !== 'all' && asset.domain !== domainFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return (
        asset.name.toLowerCase().includes(q) ||
        asset.callsign.toLowerCase().includes(q) ||
        asset.identifier.toLowerCase().includes(q) ||
        (asset.assetType ?? '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Summary cards */}
      <div className="flex gap-2 p-3 pb-0">
        <Kpi
          icon={<Ship aria-hidden className="w-3.5 h-3.5" />}
          label={t('vessels')}
          value={vesselsCount}
          tone="bg-sky-100 text-sky-700 dark:bg-cyan-400/15 dark:text-cyan-300"
        />
        <Kpi
          icon={<HelicopterIcon className="w-3.5 h-3.5" />}
          label={t('helicopters')}
          value={helisCount}
          tone="bg-emerald-100 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300"
        />
        {canViewAlerts && (
          <Kpi
            icon={<Bell aria-hidden className="w-3.5 h-3.5" />}
            label={t('openAlertsLabel')}
            value={openAlerts}
            tone={
              openAlerts > 0
                ? 'bg-rose-100 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300'
                : 'bg-slate-200 text-slate-600 dark:bg-white/10 dark:text-slate-400'
            }
          />
        )}
      </div>

      <BaseStationCard />

      {/* Search & Filters */}
      <div className="p-3 border-b border-slate-200 dark:border-white/10 space-y-2">
        <div className="relative">
          <Search
            aria-hidden
            className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400"
          />
          <input
            type="search"
            aria-label={t('filterPlaceholder')}
            placeholder={t('filterPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-dark-canvas text-slate-900 dark:text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-sky-500 dark:focus:ring-cyan-500"
          />
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label={t('domainFilter')}
            className="flex items-center bg-slate-100 dark:bg-dark-canvas p-0.5 rounded-lg border border-slate-200 dark:border-white/10"
          >
            {(['all', 'vessel', 'helicopter'] as const).map((val) => (
              <button
                key={val}
                type="button"
                aria-pressed={domainFilter === val}
                onClick={() => setDomainFilter(val)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-md ${
                  domainFilter === val
                    ? 'bg-white dark:bg-dark-raised text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {t(`domain.${val}`)}
              </button>
            ))}
          </div>

          <FleetPicker />
        </div>

        <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={activeOnly}
            onChange={(e) => setActiveOnly(e.target.checked)}
          />
          {t('activeOnly')}
        </label>
      </div>

      {/* Fleet Roster (Symbol + Name) */}
      <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-100 dark:divide-white/5">
        {filteredAssets.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-600 dark:text-slate-400">
            {t('noMatch')}
          </div>
        ) : (
          filteredAssets.map((asset) => (
            <AssetRow
              key={asset.id}
              asset={live.get(asset.id) ?? asset}
              selected={asset.id === selectedAssetId}
              type={asset.vesselType ? types[asset.vesselType] : undefined}
              now={tick}
              ghost={ghosts.has(asset.id)}
            />
          ))
        )}
      </div>

      {canViewAlerts && <AlertFeed canHandleAlerts={canHandleAlerts} />}
    </div>
  );
}
