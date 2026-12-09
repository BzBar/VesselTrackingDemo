import { Circle, Crosshair, Edit3, Pentagon, Trash2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { readableError } from '../../api/client.ts';
import { focusLocation } from '../../stores/map.ts';
import { editGeofence, selectTool } from '../../stores/ui.ts';
import { getGeometryCenter } from '../../utils/spatialMath.ts';
import { SeverityTag } from '../alerts/SeverityTag.tsx';
import { Notice } from '../layout/Notice.tsx';
import { fleetsQuery } from '../fleets/api.ts';
import { vesselTypesQuery } from '../vesselTypes/api.ts';
import { geofencesQuery, isStored, useDeleteGeofence, useSaveGeofence } from './api.ts';

// Geofences & Rules: server geofences; edits are optimistic and roll back on error.
export function GeofencesTab({ canManage }: { canManage: boolean }) {
  const { t } = useTranslation('ops');
  const query = useQuery(geofencesQuery);
  const geofences = query.data ?? [];
  const fleets = useQuery(fleetsQuery).data;
  const vesselTypes = useQuery(vesselTypesQuery).data;
  // Fleet / Vessel type values are ids: show the names (an unknown id shows as is).
  const names = (mode: string): Map<string, string> =>
    new Map((mode === 'by_group' ? fleets : vesselTypes)?.map((x) => [x.id, x.name]));
  const save = useSaveGeofence();
  const remove = useDeleteGeofence();
  const failed = query.error ?? save.error ?? remove.error;
  const notice = failed ? { type: 'err' as const, msg: readableError(failed) } : null;

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div className="p-3.5 border-b border-slate-200 dark:border-white/10 space-y-2.5">
        <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          {t('geofences.intro')}
        </div>
        {canManage && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => selectTool('draw_polygon', canManage)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 transition-colors whitespace-nowrap"
            >
              <Pentagon aria-hidden className="w-3.5 h-3.5" />
              {t('geofences.new')}
            </button>
            <button
              type="button"
              onClick={() => selectTool('draw_circle', canManage)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Circle aria-hidden className="w-3.5 h-3.5" />
              {t('geofences.circle')}
            </button>
          </div>
        )}
        <Notice notice={notice} />
      </div>

      <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200 dark:divide-white/10">
        {query.isPending && (
          <div className="p-4 text-xs text-slate-600 dark:text-slate-400">
            {t('geofences.loading')}
          </div>
        )}
        {geofences.map((gf) => {
          const center = getGeometryCenter(gf.geometry);
          const targetSummary =
            gf.targetMode === 'all'
              ? t('targetMode.all')
              : `${t(`targetMode.${gf.targetMode}`)}: ${gf.targetValues
                  .map((v) =>
                    gf.targetMode === 'by_asset_list' ? v : (names(gf.targetMode).get(v) ?? v),
                  )
                  .join(', ')}`;

          return (
            <div key={gf.id} className="p-3.5 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: gf.color }}
                    />
                    <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {gf.name}
                    </h4>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                    <SeverityTag severity={gf.severity} />
                    <span aria-hidden="true">·</span>
                    <span>{t(`ruleType.${gf.ruleType}`)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{t(`geofenceSource.${gf.source}`)}</span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={!canManage || !isStored(gf)}

                  onClick={() =>
                    save.mutate({ zone: { ...gf, enabled: !gf.enabled }, isNew: false })
                  }
                  className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                    gf.enabled
                      ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10'
                      : 'border-slate-300 dark:border-white/10 text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {gf.enabled ? t('geofences.active') : t('geofences.paused')}
                </button>
              </div>

              <p className="text-[11px] text-slate-600 dark:text-slate-400">{gf.description}</p>

              <div className="text-[11px] font-mono text-slate-700 dark:text-slate-300 truncate">
                {t('geofences.target', { summary: targetSummary })}
                {gf.maxSpeedKts ? ` · ${t('geofences.limit', { kts: gf.maxSpeedKts })}` : ''}
                {gf.maxLoiterMinutes
                  ? ` · ${t('geofences.dwell', { minutes: gf.maxLoiterMinutes })}`
                  : ''}
              </div>

              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => focusLocation(center[0], center[1], 9)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                >
                  <Crosshair aria-hidden className="w-3 h-3" />
                  {t('geofences.locate')}
                </button>
                {canManage && isStored(gf) && (
                  <>
                    <button
                      type="button"
                      onClick={() => editGeofence(gf)}
                      className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                    >
                      <Edit3 aria-hidden className="w-3 h-3" />
                      {t('geofences.edit')}
                    </button>
                    <button
                      type="button"
                      onClick={() => remove.mutate(gf.id)}
                      className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 hover:underline ml-auto"
                    >
                      <Trash2 aria-hidden className="w-3 h-3" />
                      {t('geofences.delete')}
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
