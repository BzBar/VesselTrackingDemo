import { Eye, EyeOff, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readableError } from '../../api/client.ts';
import { setGisLayerOpacity, toggleGisLayer, useLayers } from '../../stores/layers.ts';
import type { GisOverlayLayer } from '../../types/tracking.ts';
import { Notice, type NoticeState } from '../layout/Notice.tsx';
import { promoteLayerToGeofence, useDeleteLayer } from './actions.ts';

// Stored layers. Show/hide and opacity are this browser's view settings; remove is optimistic.
export function OverlayList({ canPromote }: { canPromote: boolean }) {
  const { t } = useTranslation('admin');
  const gisLayers = useLayers((s) => s.gisLayers);
  const remove = useDeleteLayer();
  const [promoteError, setPromoteError] = useState<NoticeState>(null);
  const notice: NoticeState = remove.error
    ? { type: 'err', msg: readableError(remove.error) }
    : promoteError;
  const promote = (layer: GisOverlayLayer) => {
    setPromoteError(null);
    promoteLayerToGeofence(layer).catch((err) =>
      setPromoteError({ type: 'err', msg: readableError(err) }),
    );
  };

  return (
    <div className="p-4 space-y-2.5">
      <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
        {t('overlays.title', { count: gisLayers.length })}
      </h3>
      <Notice notice={notice} />
      {gisLayers.length === 0 ? (
        <p className="text-[11px] text-slate-600 dark:text-slate-400">{t('overlays.empty')}</p>
      ) : (
        <div className="space-y-2.5">
          {gisLayers.map((layer) => (
            <div
              key={layer.id}
              className="p-2.5 rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-dark-canvas space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: layer.color }}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                      {layer.name}
                    </div>
                    <div className="text-[10px] font-mono text-slate-600 dark:text-slate-400">
                      {layer.kind.replace('_', ' ')} · {layer.crsLabel} ·{' '}
                      {t('overlays.features', { count: layer.featureCount })}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => toggleGisLayer(layer.id)}
                    aria-label={
                      layer.visible
                        ? t('overlays.hide', { name: layer.name })
                        : t('overlays.show', { name: layer.name })
                    }
                    aria-pressed={layer.visible}
                    className="p-1 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                  >
                    {layer.visible ? (
                      <Eye aria-hidden className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff aria-hidden className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(layer.id)}
                    aria-label={t('overlays.remove', { name: layer.name })}
                    className="p-1 text-rose-600 dark:text-rose-400 hover:text-rose-700"
                  >
                    <Trash2 aria-hidden className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[10px] text-slate-600 dark:text-slate-400">
                  {t('overlays.opacity')}
                </span>
                <input
                  type="range"
                  aria-label={t('overlays.opacityOf', { name: layer.name })}
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={layer.opacity}
                  onChange={(e) => setGisLayerOpacity(layer.id, Number(e.target.value))}
                  className="flex-1 h-1 accent-sky-600 dark:accent-cyan-500"
                />
              </div>

              {canPromote && layer.kind === 'shapefile' && (
                <button
                  type="button"
                  onClick={() => promote(layer)}
                  className="w-full inline-flex items-center justify-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded border border-sky-500/40 text-sky-700 dark:text-cyan-400 hover:bg-sky-500/10 transition-colors"
                >
                  <Plus aria-hidden className="w-3 h-3" />
                  {t('overlays.promote')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
