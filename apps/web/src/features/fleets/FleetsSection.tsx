import { useQuery } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readableError } from '../../api/client.ts';
import { useRoster } from '../tracks/assets.ts';
import { type Fleet, fleetsQuery, useAddFleet, useDeleteFleet, useUpdateFleet } from './api.ts';
import { parseMmsis } from './mmsis.ts';

const FIELD =
  'px-2 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100 placeholder:text-slate-500';
const CHIPS_SHOWN = 40;

interface Draft {
  name: string;
  text: string;
}

// Live vessel names for the listed MMSIs; the rest are "not seen yet".
function Chips({ mmsis }: { mmsis: string[] }) {
  const { t } = useTranslation('admin');
  const roster = useRoster();
  const names = new Map(
    roster.filter((a) => a.domain === 'vessel').map((a) => [a.identifier, a.name]),
  );
  const seen = mmsis.filter((m) => names.has(m));
  const unseen = mmsis.length - seen.length;
  return (
    <p className="flex flex-wrap gap-1 text-[10px]">
      {seen.slice(0, CHIPS_SHOWN).map((m) => (
        <span
          key={m}
          title={m}
          className="px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-800 dark:bg-cyan-400/15 dark:text-cyan-200"
        >
          {names.get(m)}
        </span>
      ))}
      {seen.length > CHIPS_SHOWN && (
        <span className="px-1.5 py-0.5 text-slate-600 dark:text-slate-400">
          {t('fleets.more', { count: seen.length - CHIPS_SHOWN })}
        </span>
      )}
      {unseen > 0 && (
        <span className="px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-400">
          {t('fleets.notSeen', { count: unseen })}
        </span>
      )}
    </p>
  );
}

function Editor({
  draft,
  setDraft,
  label,
  onCommit,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  label: (what: string) => string;
  onCommit?: (name: string, mmsis: string[]) => void;
}) {
  const { t } = useTranslation('admin');
  const parsed = parseMmsis(draft.text);
  const problem = typeof parsed === 'string' ? parsed : null;
  const errorId = useId();
  const commit = () => {
    if (draft.name.trim() && !problem) onCommit?.(draft.name.trim(), parsed as string[]);
  };
  return (
    <div className="space-y-1 min-w-0">
      <input
        aria-label={label(t('fleets.name'))}
        placeholder={t('fleets.name')}
        className={`${FIELD} w-full`}
        maxLength={60}
        value={draft.name}
        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        onBlur={commit}
      />
      <textarea
        aria-label={label(t('fleets.mmsis'))}
        aria-invalid={problem ? true : undefined}
        aria-describedby={problem ? errorId : undefined}
        placeholder={t('fleets.mmsisPlaceholder')}
        rows={3}
        className={`${FIELD} w-full font-mono ${problem ? 'border-rose-500 dark:border-rose-400' : ''}`}
        value={draft.text}
        onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        onBlur={commit}
      />
      {problem ? (
        <p id={errorId} className="text-[10px] text-rose-700 dark:text-rose-300">
          {problem}
        </p>
      ) : (
        <>
          <p className="text-[10px] text-slate-600 dark:text-slate-400">
            {t('fleets.count', { count: (parsed as string[]).length })}
          </p>
          <Chips mmsis={parsed as string[]} />
        </>
      )}
    </div>
  );
}

const toDraft = (f: Fleet): Draft => ({ name: f.name, text: f.mmsis.join('\n') });

function Row({
  fleet,
  onSave,
  onDelete,
}: {
  fleet: Fleet;
  onSave: (f: Fleet) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('admin');
  const [draft, setDraft] = useState(() => toDraft(fleet));
  return (
    <li className="grid grid-cols-[1fr_1.75rem] gap-2 items-start">
      <Editor
        draft={draft}
        setDraft={setDraft}
        label={(what) => `${what} - ${fleet.name}`}
        onCommit={(name, mmsis) => {
          if (name !== fleet.name || mmsis.join() !== fleet.mmsis.join())
            onSave({ ...fleet, name, mmsis });
        }}
      />
      <button
        type="button"
        aria-label={t('fleets.delete', { name: fleet.name })}
        onClick={onDelete}
        className="p-1 rounded-md text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10"
      >
        <Trash2 aria-hidden className="w-3.5 h-3.5" />
      </button>
    </li>
  );
}

// "Fleets" section of the Configuration popup (gis:manage): a name and a pasted list of AIS_IDs.
export function FleetsSection() {
  const { t } = useTranslation('admin');
  const query = useQuery(fleetsQuery);
  const add = useAddFleet();
  const update = useUpdateFleet();
  const remove = useDeleteFleet();
  const [form, setForm] = useState<Draft>({ name: '', text: '' });
  const error = query.error ?? add.error ?? update.error ?? remove.error;
  const parsed = parseMmsis(form.text);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || typeof parsed === 'string') return;
    [add, update, remove].forEach((m) => m.reset());
    add.mutate(
      { name: form.name.trim(), mmsis: parsed },
      { onSuccess: () => setForm({ name: '', text: '' }) },
    );
  };

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {t('fleets.title')}
        </h3>
        <p className="text-[11px] text-slate-600 dark:text-slate-400">{t('fleets.hint')}</p>
      </div>
      {error && (
        <p role="alert" className="text-[11px] text-rose-700 dark:text-rose-300">
          {readableError(error)}
        </p>
      )}
      <ul className="space-y-3">
        {(query.data ?? []).map((f) => (
          <Row
            key={`${f.id}|${f.name}|${f.mmsis.join()}`}
            fleet={f}
            onSave={(next) => {
              [add, update, remove].forEach((m) => m.reset());
              update.mutate(next);
            }}
            onDelete={() => remove.mutate(f.id)}
          />
        ))}
      </ul>
      <form
        onSubmit={submit}
        className="grid grid-cols-[1fr_1.75rem] gap-2 items-start border-t border-slate-200 dark:border-white/10 pt-3"
      >
        <Editor draft={form} setDraft={setForm} label={(what) => `${what} (${t('fleets.new')})`} />
        <button
          type="submit"
          aria-label={t('fleets.add')}
          title={t('fleets.add')}
          className="p-1 rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400"
        >
          <Plus aria-hidden className="w-3.5 h-3.5" />
        </button>
      </form>
    </div>
  );
}
