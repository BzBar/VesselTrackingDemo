import { useQuery } from '@tanstack/react-query';
import { Bookmark, Check, Crosshair, Edit3, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readableError } from '../../api/client.ts';
import { focusLocation, useMapStore } from '../../stores/map.ts';
import { Notice } from '../layout/Notice.tsx';
import {
  bookmarksQuery,
  useCreateBookmark,
  useDeleteBookmark,
  useRenameBookmark,
  useRestoreDefaultBookmarks,
} from './bookmarks.ts';

// The only drawer element that subscribes to the live map view: follow mode moves it per tick.
function CurrentView() {
  const { t } = useTranslation('admin');
  const v = useMapStore((s) => s.liveMapView);
  return (
    <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
      {t('bookmarks.currentView', {
        lat: v.lat.toFixed(4),
        lon: v.lon.toFixed(4),
        zoom: v.zoom.toFixed(1),
      })}
    </div>
  );
}

// Personal + shared bookmarks from the API. Shared ones need bookmarks:shared to change.
export function BookmarksSection({ canShare }: { canShare: boolean }) {
  const { t } = useTranslation('admin');
  const query = useQuery(bookmarksQuery);
  const extentBookmarks = query.data ?? [];
  const create = useCreateBookmark();
  const rename = useRenameBookmark();
  const remove = useDeleteBookmark();
  const restore = useRestoreDefaultBookmarks();
  const error = query.error ?? create.error ?? rename.error ?? remove.error ?? restore.error;

  const [newExtentLabel, setNewExtentLabel] = useState('');
  const [shareNew, setShareNew] = useState(false);
  const [editingExtentId, setEditingExtentId] = useState<string | null>(null);
  const [editingExtentLabel, setEditingExtentLabel] = useState('');
  const [extentFeedback, setExtentFeedback] = useState<string | null>(null);

  const restoreDefaults = () =>
    restore.mutate(extentBookmarks, {
      onSuccess: () => setExtentFeedback(t('bookmarks.restored')),
    });

  return (
    <div className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
          {t('bookmarks.title', { count: extentBookmarks.length })}
        </h3>
        <button
          type="button"
          disabled={restore.isPending}
          onClick={() => {
            setEditingExtentId(null);
            restoreDefaults();
          }}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-sky-600 dark:hover:text-cyan-400 transition-colors whitespace-nowrap shrink-0"
        >
          <RotateCcw aria-hidden className="w-3 h-3" />
          {t('bookmarks.restore')}
        </button>
      </div>

      <CurrentView />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const clean = newExtentLabel.trim();
          if (!clean) return;
          const { lat, lon, zoom } = useMapStore.getState().liveMapView;
          create.mutate(
            {
              id: `new-${Date.now()}`,
              label: clean,
              center: [Number(lat.toFixed(4)), Number(lon.toFixed(4))],
              zoom: Math.round(zoom),
              shared: canShare && shareNew,
            },
            { onSuccess: () => setExtentFeedback(t('bookmarks.saved', { label: clean })) },
          );
          setNewExtentLabel('');
        }}
        className="flex items-center gap-2"
      >
        <input
          type="text"
          value={newExtentLabel}
          onChange={(e) => setNewExtentLabel(e.target.value)}
          aria-label={t('bookmarks.name')}
          placeholder={t('bookmarks.namePlaceholder')}
          className="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100 placeholder:text-slate-500"
        />
        <button
          type="submit"
          disabled={!newExtentLabel.trim()}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus aria-hidden className="w-3.5 h-3.5" />
          {t('bookmarks.saveView')}
        </button>
      </form>
      {canShare && (
        <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={shareNew}
            onChange={(e) => setShareNew(e.target.checked)}
          />
          <span>{t('bookmarks.share')}</span>
        </label>
      )}
      <Notice notice={error ? { type: 'err', msg: readableError(error) } : null} />

      {extentFeedback && (
        <div
          role="status"
          className="px-2.5 py-1.5 rounded text-[11px] bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2"
        >
          <span>{extentFeedback}</span>
          <button
            type="button"
            onClick={() => setExtentFeedback(null)}
            className="text-emerald-700 dark:text-emerald-300 hover:opacity-75"
            aria-label={t('bookmarks.dismiss')}
          >
            <X aria-hidden className="w-3 h-3" />
          </button>
        </div>
      )}

      {extentBookmarks.length === 0 ? (
        <div className="p-3 rounded-md border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
          <p className="text-[11px] text-slate-600 dark:text-slate-400">{t('bookmarks.empty')}</p>
          <button
            type="button"
            disabled={restore.isPending}
            onClick={restoreDefaults}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <RotateCcw aria-hidden className="w-3 h-3" />
            {t('bookmarks.restoreExtents')}
          </button>
        </div>
      ) : (
        <div className="border border-slate-200 dark:border-slate-800 rounded-md divide-y divide-slate-200 dark:divide-slate-800 bg-white dark:bg-[#090E1A]">
          {extentBookmarks.map((ext) => {
            const isEditing = editingExtentId === ext.id;
            return (
              <div key={ext.id} className="px-3 py-2 space-y-1.5">
                {isEditing ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const clean = editingExtentLabel.trim();
                      if (!clean) return;
                      rename.mutate(
                        { ...ext, label: clean },
                        {
                          onSuccess: () =>
                            setExtentFeedback(t('bookmarks.renamed', { label: clean })),
                        },
                      );
                      setEditingExtentId(null);
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <input
                      type="text"
                      autoFocus
                      aria-label={t('bookmarks.name')}
                      value={editingExtentLabel}
                      onChange={(e) => setEditingExtentLabel(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setEditingExtentId(null);
                        }
                      }}
                      className="flex-1 min-w-0 px-2 py-1 text-xs rounded border border-sky-500 dark:border-cyan-500 bg-white dark:bg-[#0F172A] text-slate-900 dark:text-slate-100"
                    />
                    <button
                      type="submit"
                      disabled={!editingExtentLabel.trim()}
                      title={t('bookmarks.saveName')}
                      aria-label={t('bookmarks.saveName')}
                      className="p-1 rounded bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 disabled:opacity-45"
                    >
                      <Check aria-hidden className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingExtentId(null)}
                      title={t('bookmarks.cancelRename')}
                      aria-label={t('bookmarks.cancelRename')}
                      className="p-1 rounded border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
                    >
                      <X aria-hidden className="w-3.5 h-3.5" />
                    </button>
                  </form>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Bookmark
                          aria-hidden
                          className="w-3.5 h-3.5 text-sky-600 dark:text-cyan-400 shrink-0"
                        />
                        <span className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
                          {ext.label}
                        </span>
                        {ext.shared && (
                          <span className="text-[10px] text-slate-600 dark:text-slate-400 shrink-0">
                            {t('bookmarks.shared')}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-400 shrink-0">
                        Z{ext.zoom}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                        {ext.center[0].toFixed(4)}°, {ext.center[1].toFixed(4)}°
                      </span>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => focusLocation(ext.center[0], ext.center[1], ext.zoom)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                        >
                          <Crosshair aria-hidden className="w-3 h-3" />
                          {t('bookmarks.focus')}
                        </button>
                        {(canShare || !ext.shared) && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingExtentId(ext.id);
                                setEditingExtentLabel(ext.label);
                              }}
                              className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                            >
                              <Edit3 aria-hidden className="w-3 h-3" />
                              {t('bookmarks.rename')}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                remove.mutate(ext.id);
                                if (editingExtentId === ext.id) {
                                  setEditingExtentId(null);
                                }
                              }}
                              className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 hover:underline"
                            >
                              <Trash2 aria-hidden className="w-3 h-3" />
                              {t('bookmarks.delete')}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
