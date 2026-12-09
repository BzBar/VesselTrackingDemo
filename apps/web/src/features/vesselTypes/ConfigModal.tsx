import { useQuery } from '@tanstack/react-query';
import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readableError } from '../../api/client.ts';
import { useDialog } from '../../components/useDialog.ts';
import { FleetsSection } from '../fleets/FleetsSection.tsx';
import {
  type VesselSymbol,
  type VesselType,
  useAddVesselType,
  useDeleteVesselType,
  useResetVesselTypes,
  useUpdateVesselType,
  vesselTypesQuery,
} from './api.ts';
import { formatRanges, parseRanges, SYMBOL_PATHS, SYMBOLS } from './symbols.ts';

const FIELD =
  'px-2 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100 placeholder:text-slate-500';

interface Draft {
  name: string;
  ranges: string;
  colour: string;
  symbol: VesselSymbol;
}
const blank: Draft = { name: '', ranges: '', colour: '#64748b', symbol: 'ship' };

// Name, ranges, colour and symbol fields of one rule; `onCommit` gets a valid draft.
function Fields({
  draft,
  setDraft,
  label,
  onCommit,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  label: (what: string) => string;
  onCommit?: (d: Draft) => void;
}) {
  const { t } = useTranslation('admin');
  const problem = parseRanges(draft.ranges);
  const invalid = typeof problem === 'string' ? problem : null;
  const commit = (next: Draft) => {
    if (next.name.trim() && typeof parseRanges(next.ranges) !== 'string') onCommit?.(next);
  };
  const rangesId = useId();
  return (
    <>
      <input
        aria-label={label(t('vesselTypes.name'))}
        placeholder={t('vesselTypes.name')}
        className={`${FIELD} w-full min-w-0`}
        maxLength={60}
        value={draft.name}
        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        onBlur={() => commit(draft)}
      />
      <div className="min-w-0">
        <input
          aria-label={label(t('vesselTypes.ranges'))}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? rangesId : undefined}
          placeholder="31-32, 52"
          className={`${FIELD} w-full font-mono ${invalid && draft.ranges ? 'border-rose-500 dark:border-rose-400' : ''}`}
          value={draft.ranges}
          onChange={(e) => setDraft({ ...draft, ranges: e.target.value })}
          onBlur={() => commit(draft)}
        />
        {invalid && draft.ranges && (
          <p id={rangesId} className="mt-0.5 text-[10px] text-rose-700 dark:text-rose-300">
            {invalid}
          </p>
        )}
      </div>
      <input
        type="color"
        aria-label={label(t('vesselTypes.colour'))}
        className="h-7 w-7 p-0 cursor-pointer border border-slate-300 dark:border-white/10 rounded-lg"
        value={draft.colour}
        onChange={(e) => setDraft({ ...draft, colour: e.target.value })}
        onBlur={() => commit(draft)}
      />
      <span className="inline-flex items-center gap-1">
        <svg aria-hidden viewBox="0 0 36 36" className="w-5 h-5 shrink-0">
          <path d={SYMBOL_PATHS[draft.symbol]} fill={draft.colour} stroke="#64748b" />
        </svg>
        <select
          aria-label={label(t('vesselTypes.symbolCol'))}
          className={`${FIELD} px-1`}
          value={draft.symbol}
          onChange={(e) => {
            const next = { ...draft, symbol: e.target.value as VesselSymbol };
            setDraft(next);
            commit(next);
          }}
        >
          {SYMBOLS.map((s) => (
            <option key={s} value={s}>
              {t(`vesselTypes.symbol.${s}`)}
            </option>
          ))}
        </select>
      </span>
    </>
  );
}

const GRID = 'grid grid-cols-[9rem_1fr_2rem_8.5rem_1.75rem] gap-2 items-start';

function Row({
  v,
  onSave,
  onDelete,
}: {
  v: VesselType;
  onSave: (v: VesselType) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('admin');
  const [draft, setDraft] = useState<Draft>({ ...v, ranges: formatRanges(v.ranges) });
  return (
    <li className={GRID}>
      <Fields
        draft={draft}
        setDraft={setDraft}
        label={(what) => `${what} - ${v.name}`}
        onCommit={(d) => {
          const ranges = parseRanges(d.ranges);
          if (typeof ranges !== 'string' && JSON.stringify({ ...d, ranges }) !== JSON.stringify(v))
            onSave({ ...v, ...d, name: d.name.trim(), ranges });
        }}
      />
      <button
        type="button"
        aria-label={t('vesselTypes.delete', { name: v.name })}
        onClick={onDelete}
        className="p-1 rounded-md text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10"
      >
        <Trash2 aria-hidden className="w-3.5 h-3.5" />
      </button>
    </li>
  );
}

// "Vessel types" section: rules over AIS ship type code ranges.
function VesselTypesSection() {
  const { t } = useTranslation('admin');
  const query = useQuery(vesselTypesQuery);
  const add = useAddVesselType();
  const update = useUpdateVesselType();
  const remove = useDeleteVesselType();
  const reset = useResetVesselTypes();
  const [form, setForm] = useState<Draft>(blank);
  const error = query.error ?? add.error ?? update.error ?? remove.error ?? reset.error;
  const formRanges = parseRanges(form.ranges);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || typeof formRanges === 'string') return;
    [add, update, remove, reset].forEach((m) => m.reset());
    add.mutate(
      { ...form, name: form.name.trim(), ranges: formRanges },
      { onSuccess: () => setForm(blank) },
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            {t('vesselTypes.title')}
          </h3>
          <p className="text-[11px] text-slate-600 dark:text-slate-400">{t('vesselTypes.hint')}</p>
        </div>
        <button
          type="button"
          onClick={() => window.confirm(t('vesselTypes.resetConfirm')) && reset.mutate()}
          className="inline-flex items-center gap-1 shrink-0 whitespace-nowrap text-[11px] text-slate-700 dark:text-slate-300 hover:underline"
        >
          <RotateCcw aria-hidden className="w-3 h-3" />
          {t('vesselTypes.reset')}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-[11px] text-rose-700 dark:text-rose-300">
          {readableError(error)}
        </p>
      )}
      <ul className="space-y-2">
        {(query.data ?? []).map((v) => (
          <Row
            key={`${v.id}|${v.name}|${JSON.stringify(v.ranges)}|${v.colour}|${v.symbol}`}
            v={v}
            onSave={(next) => update.mutate(next)}
            onDelete={() => remove.mutate(v.id)}
          />
        ))}
      </ul>
      <form
        onSubmit={submit}
        className="space-y-1.5 border-t border-slate-200 dark:border-white/10 pt-3"
      >
        <div className={GRID}>
          <Fields
            draft={form}
            setDraft={setForm}
            label={(what) => `${what} (${t('vesselTypes.new')})`}
          />
          <button
            type="submit"
            aria-label={t('vesselTypes.add')}
            title={t('vesselTypes.add')}
            className="p-1 rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400"
          >
            <Plus aria-hidden className="w-3.5 h-3.5" />
          </button>
        </div>
      </form>
    </div>
  );
}

type Section = 'types' | 'fleets';

// Configuration popup (gis:manage), opened from the gear in the top bar: one section at a time.
export function ConfigModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('admin');
  const dialog = useDialog(onClose);
  const titleId = useId();
  const [section, setSection] = useState<Section>('types');

  return (
    <div className="fixed inset-0 z-[1000] bg-slate-950/60 flex items-center justify-center p-4">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-2xl rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-dark-panel shadow-xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/10 flex items-center justify-between">
          <h2
            id={titleId}
            className="text-base font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]"
          >
            {t('config.title')}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('config.close')}
            title={t('config.close')}
            className="p-1.5 rounded text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X aria-hidden className="w-4 h-4" />
          </button>
        </div>
        <div
          role="group"
          aria-label={t('config.sections')}
          className="px-5 pt-3 flex gap-1 text-xs border-b border-slate-200 dark:border-white/10"
        >
          {(['types', 'fleets'] as const).map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={section === s}
              onClick={() => setSection(s)}
              className={`px-3 py-1.5 -mb-px rounded-t-md border-b-2 font-medium ${
                section === s
                  ? 'border-sky-600 dark:border-cyan-400 text-slate-900 dark:text-slate-100'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {t(s === 'types' ? 'vesselTypes.title' : 'fleets.title')}
            </button>
          ))}
        </div>
        <section className="p-5 max-h-[75vh] overflow-y-auto ops-scroll text-xs text-slate-800 dark:text-slate-200">
          {section === 'types' ? <VesselTypesSection /> : <FleetsSection />}
        </section>
      </div>
    </div>
  );
}
