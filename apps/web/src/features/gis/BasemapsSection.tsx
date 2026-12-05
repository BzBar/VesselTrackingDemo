import { useQuery } from '@tanstack/react-query';
import { Edit3, Plus, Star, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readableError } from '../../api/client.ts';
import { useMapStore } from '../../stores/map.ts';
import { Notice } from '../layout/Notice.tsx';
import {
  type Basemap,
  basemapsQuery,
  chooseBasemap,
  useCreateBasemap,
  useDeleteBasemap,
  useUpdateBasemap,
} from './basemaps.ts';

const FIELD =
  'w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100 placeholder:text-slate-500';
// Theme filter values; labels: admin.json basemaps.theme.<value or "any">.
const THEMES = ['', 'light', 'dark'] as const;
// Product names and URL patterns: not translated.
const KIND_LABEL: Record<Basemap['kind'], string> = { xyz: 'XYZ', arcgis_mapserver: 'ArcGIS' };
const ARCGIS_MAPSERVER = 'ArcGIS MapServer';
const URL_HINT = 'https://host/{z}/{x}/{y}.png or https://.../MapServer';

// The user's basemap (persisted per user); "Theme default" follows the dark/light switch.
export function BasemapPicker({ className = FIELD }: { className?: string }) {
  const { t } = useTranslation('admin');
  const basemaps = useQuery(basemapsQuery).data ?? [];
  const chosen = useMapStore((s) => s.basemapId);
  const value = basemaps.find((b) => b.id === chosen)?.id ?? '';
  return (
    <select
      aria-label={t('basemaps.basemap')}
      value={value}
      onChange={(e) => chooseBasemap(e.target.value || null)}
      className={className}
    >
      <option value="">{t('basemaps.themeDefault')}</option>
      {basemaps.map((b) => (
        <option key={b.id} value={b.id}>
          {b.label}
        </option>
      ))}
    </select>
  );
}

const blank = (): Basemap => ({
  id: '',
  label: '',
  kind: 'xyz',
  url: '',
  attribution: '',
  is_default: false,
  theme: null,
});

// GIS Admin list: create / edit / delete / set default. The API validates URLs (422 shown here).
export function BasemapAdmin() {
  const { t } = useTranslation('admin');
  const themeLabel = (theme: Basemap['theme'] | '' | undefined) =>
    t(`basemaps.theme.${theme || 'any'}` as const);
  const query = useQuery(basemapsQuery);
  const create = useCreateBasemap();
  const update = useUpdateBasemap();
  const remove = useDeleteBasemap();
  const error = query.error ?? create.error ?? update.error ?? remove.error;
  const [form, setForm] = useState<Basemap>(blank);
  const set = (patch: Partial<Basemap>) => setForm((f) => ({ ...f, ...patch }));

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.label.trim() || !form.url.trim()) return;
    [create, update, remove].forEach((m) => m.reset());
    if (form.id) update.mutate(form);
    else create.mutate({ ...form, id: `new-${Date.now()}` });
    setForm(blank());
  };

  return (
    <div className="space-y-2">
      <ul className="space-y-1">
        {(query.data ?? []).map((b) => (
          <li
            key={b.id}
            className="flex items-center justify-between gap-2 text-xs text-slate-800 dark:text-slate-200"
          >
            <span className="min-w-0 truncate">
              <span>{b.label}</span>
              <span className="ml-1 text-[10px] text-slate-600 dark:text-slate-400">
                {KIND_LABEL[b.kind]} · {themeLabel(b.theme)}
              </span>
            </span>
            <span className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                aria-label={t('basemaps.makeDefaultOf', { label: b.label })}
                title={b.is_default ? t('basemaps.default') : t('basemaps.makeDefault')}
                disabled={b.is_default}
                onClick={() => update.mutate({ ...b, is_default: true })}
                className={
                  b.is_default
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-slate-600 dark:text-slate-400 hover:text-amber-600'
                }
              >
                <Star
                  aria-hidden
                  className="w-3.5 h-3.5"
                  fill={b.is_default ? 'currentColor' : 'none'}
                />
              </button>
              <button
                type="button"
                aria-label={t('basemaps.edit', { label: b.label })}
                onClick={() => setForm(b)}
                className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              >
                <Edit3 aria-hidden className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label={t('basemaps.delete', { label: b.label })}
                onClick={() => remove.mutate(b.id)}
                className="text-rose-600 dark:text-rose-400"
              >
                <Trash2 aria-hidden className="w-3.5 h-3.5" />
              </button>
            </span>
          </li>
        ))}
      </ul>

      <form onSubmit={submit} className="space-y-1.5">
        <input
          aria-label={t('basemaps.label')}
          placeholder={t('basemaps.label')}
          value={form.label}
          onChange={(e) => set({ label: e.target.value })}
          className={FIELD}
        />
        <div className="flex gap-1.5">
          <select
            aria-label={t('basemaps.type')}
            value={form.kind}
            onChange={(e) => set({ kind: e.target.value as Basemap['kind'] })}
            className={FIELD}
          >
            <option value="xyz">{t('basemaps.xyz')}</option>
            <option value="arcgis_mapserver">{ARCGIS_MAPSERVER}</option>
          </select>
          <select
            aria-label={t('basemaps.themeField')}
            value={form.theme ?? ''}
            onChange={(e) => set({ theme: (e.target.value || null) as Basemap['theme'] })}
            className={FIELD}
          >
            {THEMES.map((v) => (
              <option key={v} value={v}>
                {themeLabel(v)}
              </option>
            ))}
          </select>
        </div>
        <input
          aria-label={t('basemaps.url')}
          placeholder={URL_HINT}
          value={form.url}
          onChange={(e) => set({ url: e.target.value })}
          className={FIELD}
        />
        <input
          aria-label={t('basemaps.attribution')}
          placeholder={t('basemaps.attributionHint')}
          value={form.attribution}
          onChange={(e) => set({ attribution: e.target.value })}
          className={FIELD}
        />
        <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300">
          <input
            type="checkbox"
            checked={form.is_default}
            onChange={(e) => set({ is_default: e.target.checked })}
          />
          <span>{t('basemaps.defaultForTheme')}</span>
        </label>
        <div className="flex gap-1.5">
          <button
            type="submit"
            disabled={!form.label.trim() || !form.url.trim()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 disabled:opacity-45"
          >
            <Plus aria-hidden className="w-3.5 h-3.5" />
            {form.id ? t('basemaps.save') : t('basemaps.add')}
          </button>
          {form.id && (
            <button
              type="button"
              onClick={() => setForm(blank())}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
            >
              <X aria-hidden className="w-3.5 h-3.5" />
              {t('cancel')}
            </button>
          )}
        </div>
      </form>
      <Notice notice={error ? { type: 'err', msg: readableError(error) } : null} />
    </div>
  );
}
