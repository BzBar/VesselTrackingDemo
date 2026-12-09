import { useState } from 'react';
import { Crosshair, Navigation, Radio, Ship, Wind, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { formatDateTime, formatNumber, REPORT_TIME } from '../i18n/index.ts';
import { HelicopterIcon } from './HelicopterIcon.tsx';
import { useVesselTypeLookup } from '../features/vesselTypes/api.ts';
import { sourceInfo } from '../features/tracks/assets.ts';
import type { TrackAsset, WindGridPayload } from '../types/tracking.ts';
import { formatCoordPair, sampleWindAt } from '../utils/spatialMath.ts';

interface AssetInspectorPanelProps {
  asset: TrackAsset | null;
  windGrid: WindGridPayload | null;
  followAssetId: string | null;
  onToggleFollow: (assetId: string) => void;
  onCenterAsset: (asset: TrackAsset) => void;
  onClose: () => void;
}

export function AssetInspectorPanel({
  asset,
  windGrid,
  followAssetId,
  onToggleFollow,
  onCenterAsset,
  onClose,
}: AssetInspectorPanelProps) {
  const { t } = useTranslation('map');
  const vesselTypes = useVesselTypeLookup();
  const [showRawJson, setShowRawJson] = useState(false);

  if (!asset) return null;

  const isHeli = asset.domain === 'helicopter';
  const localWind = sampleWindAt(windGrid, asset.lat, asset.lon, isHeli ? '80m' : '10m');
  const isFollowing = followAssetId === asset.id;
  const source = sourceInfo(asset.sourceAdapter);
  const vesselType = asset.vesselType ? vesselTypes[asset.vesselType] : undefined;

  const standardizedPayload = isHeli
    ? {
        schema: 'ADS-B / OpenSky v2',
        icao24: asset.identifier,
        callsign: asset.callsign,
        aircraft_type: asset.assetType,
        latitude: Number(asset.lat.toFixed(5)),
        longitude: Number(asset.lon.toFixed(5)),
        baro_altitude_ft: asset.altitudeFt,
        ground_speed_kts: Number(asset.speedKts.toFixed(1)),
        track_deg: Math.round(asset.headingDeg),
        fleet_group: asset.fleetGroup,
      }
    : {
        schema: 'AIS NMEA / AISstream PositionReport',
        mmsi: asset.identifier,
        callsign: asset.callsign,
        ship_name: asset.name,
        vessel_type: asset.assetType,
        latitude: Number(asset.lat.toFixed(5)),
        longitude: Number(asset.lon.toFixed(5)),
        sog_kts: Number(asset.speedKts.toFixed(1)),
        cog_deg: Math.round(asset.headingDeg),
        nav_status: asset.navStatus,
        destination: asset.destination,
        fleet_group: asset.fleetGroup,
      };

  return (
    <aside
      aria-label={t('inspector.label', { name: asset.name })}
      className="w-80 shrink-0 border-l border-slate-200 dark:border-white/10 bg-white dark:bg-dark-panel flex flex-col h-full overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-slate-200 dark:border-white/10 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            {isHeli ? (
              <HelicopterIcon className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <Ship aria-hidden className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0" />
            )}
            <span>{isHeli ? t('inspector.helicopter') : t('inspector.vessel')}</span>
            <span aria-hidden="true">·</span>
            {asset.assetType && (
              <>
                <span className="font-mono">{asset.assetType}</span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span className="font-mono">{asset.callsign}</span>
            {asset.stale && (
              <span
                title={t('inspector.staleHint')}
                className="px-1.5 py-px rounded text-[10px] font-medium bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300"
              >
                {t('inspector.stale')}
              </span>
            )}
          </div>
          <h2 className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-100 truncate font-[var(--font-display)]">
            {asset.name}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('inspector.close')}
          title={t('inspector.close')}
          className="p-1.5 rounded-md text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <X aria-hidden className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto ops-scroll p-4 space-y-5">
        {/* Quick Map Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onCenterAsset(asset)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Crosshair aria-hidden className="w-3.5 h-3.5" />
            {t('inspector.center')}
          </button>
          <button
            type="button"
            onClick={() => onToggleFollow(asset.id)}
            aria-pressed={isFollowing}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              isFollowing
                ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 border-transparent'
                : 'border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Navigation aria-hidden className="w-3.5 h-3.5" />
            {isFollowing ? t('inspector.following') : t('inspector.follow')}
          </button>
        </div>

        {/* Telemetry Readouts */}
        <div className="grid grid-cols-2 gap-px bg-slate-200 dark:bg-slate-800 border border-slate-200 dark:border-white/10 rounded-md overflow-hidden">
          <div className="bg-slate-50 dark:bg-dark-inset p-3">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              {isHeli ? t('inspector.groundSpeed') : t('inspector.sog')}
            </div>
            <div className="mt-0.5 text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {asset.speedKts.toFixed(1)}
              <span className="ml-1 text-xs font-normal text-slate-600 dark:text-slate-400">
                {t('inspector.kts')}
              </span>
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-dark-inset p-3">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              {t('inspector.heading')}
            </div>
            <div className="mt-0.5 text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {String(Math.round(asset.headingDeg)).padStart(3, '0')}°
              <span className="ml-1 text-xs font-normal text-slate-600 dark:text-slate-400">T</span>
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-dark-inset p-3">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              {isHeli ? t('inspector.altitude') : 'MMSI'}
            </div>
            <div className="mt-0.5 text-sm font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {isHeli ? `${formatNumber(asset.altitudeFt)} ft` : asset.identifier}
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-dark-inset p-3">
            <div className="text-[11px] text-slate-600 dark:text-slate-400">
              {isHeli ? t('inspector.icao') : t('inspector.eta')}
            </div>
            <div className="mt-0.5 text-sm font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {isHeli ? asset.identifier : (asset.etaLabel ?? '—')}
            </div>
          </div>
        </div>

        {/* Position & Ambient Wind */}
        <div className="space-y-2.5 text-xs border-t border-slate-200 dark:border-white/10 pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-400">{t('inspector.position')}</span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {formatCoordPair(asset.lat, asset.lon)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400">
              <Wind aria-hidden className="w-3.5 h-3.5" />
              {t('inspector.wind', { altitude: isHeli ? '80m' : '10m' })}
            </span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {localWind
                ? `${localWind.speedKts.toFixed(1)} kts @ ${String(localWind.dirDeg).padStart(3, '0')}°`
                : t('inspector.outsideGrid')}
            </span>
          </div>
          {!isHeli && vesselType && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-600 dark:text-slate-400">
                {t('inspector.vesselType')}
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-900 dark:text-slate-100 truncate">
                <span
                  aria-hidden
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: vesselType.colour }}
                />
                {vesselType.name} ({asset.vesselType})
              </span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-400">{t('inspector.destination')}</span>
            <span className="font-mono text-slate-900 dark:text-slate-100 truncate">
              {asset.destination}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-400">{t('inspector.operator')}</span>
            <span className="text-slate-900 dark:text-slate-100 text-right">
              {asset.operator ?? '—'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-400">{t('inspector.status')}</span>
            <span className="text-slate-900 dark:text-slate-100 text-right">{asset.navStatus}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400">
              <Radio aria-hidden className="w-3.5 h-3.5" />
              {t('inspector.feed')}
            </span>
            <span className="font-mono text-slate-700 dark:text-slate-300 truncate">
              {source.label}
            </span>
          </div>
          {source.attribution && (
            <div className="text-[11px] text-slate-600 dark:text-slate-400 text-right">
              {source.attribution}
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600 dark:text-slate-400">{t('inspector.lastReport')}</span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {asset.ts ? formatDateTime(asset.ts, REPORT_TIME) : '—'}
            </span>
          </div>
        </div>

        {/* Standardized API Payload Inspection */}
        <div className="border-t border-slate-200 dark:border-white/10 pt-4">
          <button
            type="button"
            onClick={() => setShowRawJson((v) => !v)}
            aria-expanded={showRawJson}
            className="w-full flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300 hover:text-sky-600 dark:hover:text-cyan-400 transition-colors"
          >
            <span>{t('inspector.payload')}</span>
            <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
              {showRawJson ? t('inspector.hide') : t('inspector.inspect')}
            </span>
          </button>
          {showRawJson && (
            <pre className="mt-2.5 p-3 rounded-md bg-slate-100 dark:bg-dark-canvas border border-slate-200 dark:border-white/10 text-[11px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto leading-relaxed">
              {JSON.stringify(standardizedPayload, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </aside>
  );
}
