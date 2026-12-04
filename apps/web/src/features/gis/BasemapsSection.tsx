import { useQuery } from '@tanstack/react-query';
import { Edit3, Plus, Star, Trash2, X } from 'lucide-react';
import { useState } from 'react';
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
  'w-full px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100 placeholder:text-slate-400';
const THEMES: Record<string, string> = { '': 'Any theme', light: 'Light', dark: 'Dark' };

// The user's basemap (persisted per user); "Theme default" follows the dark/light switch.
export function BasemapPicker({ className = FIELD }: { className?: string }) {
  const basemaps = useQuery(basemapsQuery).data ?? [];
  const chosen = useMapStore((s) => s.basemapId);
  const value = basemaps.find((b) => b.id === chosen)?.id ?? '';
  return (
    <select
      aria-label="Basemap"
      value={value}
      onChange={(e) => chooseBasemap(e.target.value || null)}
      className={className}
    >
      <option value="">Theme default</option>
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
              <span className="ml-1 text-[10px] text-slate-500 dark:text-slate-400">
                {b.kind === 'xyz' ? 'XYZ' : 'ArcGIS'} · {THEMES[b.theme ?? '']}
              </span>
            </span>
            <span className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                aria-label={`Make ${b.label} the default`}
                title={b.is_default ? 'Default' : 'Make default'}
                disabled={b.is_default}
                onClick={() => update.mutate({ ...b, is_default: true })}
                className={b.is_default ? 'text-amber-500' : 'text-slate-400 hover:text-amber-500'}
              >
                <Star className="w-3.5 h-3.5" fill={b.is_default ? 'currentColor' : 'none'} />
              </button>
              <button
                type="button"
                aria-label={`Edit ${b.label}`}
                onClick={() => setForm(b)}
                className="text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label={`Delete ${b.label}`}
                onClick={() => remove.mutate(b.id)}
                className="text-rose-600 dark:text-rose-400"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </span>
          </li>
        ))}
      </ul>

      <form onSubmit={submit} className="space-y-1.5">
        <input
          aria-label="Label"
          placeholder="Label"
          value={form.label}
          onChange={(e) => set({ label: e.target.value })}
          className={FIELD}
        />
        <div className="flex gap-1.5">
          <select
            aria-label="Type"
            value={form.kind}
            onChange={(e) => set({ kind: e.target.value as Basemap['kind'] })}
            className={FIELD}
          >
            <option value="xyz">XYZ tiles</option>
            <option value="arcgis_mapserver">ArcGIS MapServer</option>
          </select>
          <select
            aria-label="Theme"
            value={form.theme ?? ''}
            onChange={(e) => set({ theme: (e.target.value || null) as Basemap['theme'] })}
            className={FIELD}
          >
            {Object.entries(THEMES).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <input
          aria-label="URL"
          placeholder="https://host/{z}/{x}/{y}.png or https://.../MapServer"
          value={form.url}
          onChange={(e) => set({ url: e.target.value })}
          className={FIELD}
        />
        <input
          aria-label="Attribution"
          placeholder="Attribution (e.g. &copy; OpenStreetMap)"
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
          <span>Default for this theme</span>
        </label>
        <div className="flex gap-1.5">
          <button
            type="submit"
            disabled={!form.label.trim() || !form.url.trim()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 disabled:opacity-45"
          >
            <Plus className="w-3.5 h-3.5" />
            {form.id ? 'Save basemap' : 'Add basemap'}
          </button>
          {form.id && (
            <button
              type="button"
              onClick={() => setForm(blank())}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300"
            >
              <X className="w-3.5 h-3.5" />
              Cancel
            </button>
          )}
        </div>
      </form>
      <Notice notice={error ? { type: 'err', msg: readableError(error) } : null} />
    </div>
  );
}
