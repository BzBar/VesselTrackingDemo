import { useState } from 'react';
import { Crosshair, Navigation, Radio, Ship, Wind, X } from 'lucide-react';
import { HelicopterIcon } from './HelicopterIcon.tsx';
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
  const [showRawJson, setShowRawJson] = useState(false);

  if (!asset) return null;

  const isHeli = asset.domain === 'helicopter';
  const localWind = sampleWindAt(windGrid, asset.lat, asset.lon, isHeli ? '80m' : '10m');
  const isFollowing = followAssetId === asset.id;
  const source = sourceInfo(asset.sourceAdapter);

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
    <aside className="w-80 shrink-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] flex flex-col h-full overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
            {isHeli ? (
              <HelicopterIcon className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <Ship className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0" />
            )}
            <span>{isHeli ? 'Helicopter' : 'Vessel'}</span>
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
                title="No recent report: the position may be out of date"
                className="px-1.5 py-px rounded text-[10px] font-medium bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
              >
                Stale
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
          aria-label="Close inspector"
          className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto ops-scroll p-4 space-y-5">
        {/* Quick Map Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onCenterAsset(asset)}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Crosshair className="w-3.5 h-3.5" />
            Center
          </button>
          <button
            type="button"
            onClick={() => onToggleFollow(asset.id)}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
              isFollowing
                ? 'bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 border-transparent'
                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Navigation className="w-3.5 h-3.5" />
            {isFollowing ? 'Following' : 'Follow Track'}
          </button>
        </div>

        {/* Telemetry Readouts */}
        <div className="grid grid-cols-2 gap-px bg-slate-200 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-md overflow-hidden">
          <div className="bg-slate-50 dark:bg-[#0B1120] p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {isHeli ? 'Ground Speed' : 'Speed (SOG)'}
            </div>
            <div className="mt-0.5 text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {asset.speedKts.toFixed(1)}
              <span className="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400">
                kts
              </span>
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-[#0B1120] p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Heading / Track</div>
            <div className="mt-0.5 text-lg font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {String(Math.round(asset.headingDeg)).padStart(3, '0')}°
              <span className="ml-1 text-xs font-normal text-slate-500 dark:text-slate-400">T</span>
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-[#0B1120] p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {isHeli ? 'Altitude (Baro)' : 'MMSI'}
            </div>
            <div className="mt-0.5 text-sm font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {isHeli ? `${asset.altitudeFt.toLocaleString()} ft` : asset.identifier}
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-[#0B1120] p-3">
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {isHeli ? 'ICAO24 Hex' : 'ETA'}
            </div>
            <div className="mt-0.5 text-sm font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {isHeli ? asset.identifier : (asset.etaLabel ?? '—')}
            </div>
          </div>
        </div>

        {/* Position & Ambient Wind */}
        <div className="space-y-2.5 text-xs border-t border-slate-200 dark:border-slate-800 pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">WGS84 Position</span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {formatCoordPair(asset.lat, asset.lon)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
              <Wind className="w-3.5 h-3.5" />
              Ambient Wind ({isHeli ? '80m' : '10m'})
            </span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {localWind
                ? `${localWind.speedKts.toFixed(1)} kts @ ${String(localWind.dirDeg).padStart(3, '0')}°`
                : 'Outside grid'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">Destination</span>
            <span className="font-mono text-slate-900 dark:text-slate-100 truncate">
              {asset.destination}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">Fleet Group</span>
            <span className="text-slate-900 dark:text-slate-100 text-right">
              {asset.fleetGroup ?? '—'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">Operator</span>
            <span className="text-slate-900 dark:text-slate-100 text-right">
              {asset.operator ?? '—'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">Status</span>
            <span className="text-slate-900 dark:text-slate-100 text-right">{asset.navStatus}</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
              <Radio className="w-3.5 h-3.5" />
              Feed Adapter
            </span>
            <span className="font-mono text-slate-700 dark:text-slate-300 truncate">
              {source.label}
            </span>
          </div>
          {source.attribution && (
            <div className="text-[11px] text-slate-500 dark:text-slate-400 text-right">
              {source.attribution}
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 dark:text-slate-400">Last Report</span>
            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {asset.ts ? new Date(asset.ts).toLocaleTimeString() : '—'}
            </span>
          </div>
        </div>

        {/* Standardized API Payload Inspection */}
        <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
          <button
            type="button"
            onClick={() => setShowRawJson((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300 hover:text-sky-600 dark:hover:text-cyan-400 transition-colors"
          >
            <span>Standardized API Payload</span>
            <span className="font-mono text-[11px] text-slate-500">
              {showRawJson ? 'Hide' : 'Inspect JSON'}
            </span>
          </button>
          {showRawJson && (
            <pre className="mt-2.5 p-3 rounded-md bg-slate-100 dark:bg-[#090E1A] border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto leading-relaxed">
              {JSON.stringify(standardizedPayload, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </aside>
  );
}
