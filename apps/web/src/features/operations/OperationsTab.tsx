import { Search, Ship } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { focusLocation } from '../../stores/map.ts';
import { selectAsset, useSelection } from '../../stores/selection.ts';
import type { FleetGroup } from '../../types/tracking.ts';
import { HelicopterIcon } from '../../components/HelicopterIcon.tsx';
import { livePosition, useRoster } from '../tracks/assets.ts';
import { AlertFeed } from './AlertFeed.tsx';

const FLEET_GROUPS: Array<'ALL' | FleetGroup> = [
  'ALL',
  'PTTEP Offshore Supply',
  'Chevron Gulf Logistics',
  'Songkhla Heli Wing',
  'U-Tapao Aviation Ops',
  'Third-Party Transit',
  'Royal Thai Navy',
];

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
  const [groupFilter, setGroupFilter] = useState<'ALL' | FleetGroup>('ALL');

  const vesselsCount = assets.filter((a) => a.domain === 'vessel').length;
  const helisCount = assets.filter((a) => a.domain === 'helicopter').length;

  const filteredAssets = assets.filter((asset) => {
    if (domainFilter !== 'all' && asset.domain !== domainFilter) return false;
    if (groupFilter !== 'ALL' && asset.fleetGroup !== groupFilter) return false;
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
      {/* Summary KPI Row */}
      <div className="grid grid-cols-2 border-b border-slate-200 dark:border-slate-800 divide-x divide-slate-200 dark:divide-slate-800">
        <div className="px-3 py-2.5">
          <div className="text-[11px] text-slate-600 dark:text-slate-400">{t('vessels')}</div>
          <div className="text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {vesselsCount}
          </div>
        </div>
        <div className="px-3 py-2.5">
          <div className="text-[11px] text-slate-600 dark:text-slate-400">{t('helicopters')}</div>
          <div className="text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
            {helisCount}
          </div>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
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
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-900 dark:text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-sky-500 dark:focus:ring-cyan-500"
          />
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label={t('domainFilter')}
            className="flex items-center bg-slate-100 dark:bg-[#090E1A] p-0.5 rounded-md border border-slate-200 dark:border-slate-800"
          >
            {(['all', 'vessel', 'helicopter'] as const).map((val) => (
              <button
                key={val}
                type="button"
                aria-pressed={domainFilter === val}
                onClick={() => setDomainFilter(val)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors ${
                  domainFilter === val
                    ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {t(`domain.${val}`)}
              </button>
            ))}
          </div>

          <select
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value as 'ALL' | FleetGroup)}
            aria-label={t('groupFilter')}
            className="flex-1 min-w-0 px-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#090E1A] text-slate-800 dark:text-slate-200 truncate"
          >
            {FLEET_GROUPS.map((g) => (
              <option key={g} value={g}>
                {g === 'ALL' ? t('allGroups') : g}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Fleet Roster (Symbol + Name) */}
      <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-100 dark:divide-slate-800/80">
        {filteredAssets.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-600 dark:text-slate-400">
            {t('noMatch')}
          </div>
        ) : (
          filteredAssets.map((asset) => {
            const selected = asset.id === selectedAssetId;
            return (
              <button
                key={asset.id}
                type="button"
                onClick={() => {
                  selectAsset(asset.id);
                  // The roster has no live positions: fly to where the asset is now.
                  const [lat, lon] = livePosition(asset);
                  focusLocation(lat, lon, 9);
                }}
                className={`w-full text-left px-3.5 py-2.5 flex items-center gap-2.5 transition-colors ${
                  selected
                    ? 'bg-sky-50 dark:bg-cyan-500/10'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                {asset.domain === 'helicopter' ? (
                  <HelicopterIcon className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <Ship className="w-4 h-4 text-sky-600 dark:text-cyan-400 shrink-0" />
                )}
                <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                  {asset.name}
                </span>
              </button>
            );
          })
        )}
      </div>

      {canViewAlerts && <AlertFeed canHandleAlerts={canHandleAlerts} />}
    </div>
  );
}
