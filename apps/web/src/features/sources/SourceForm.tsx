import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readableError } from '../../api/client.ts';
import type { ApiAdapterDomain } from '../../types/tracking.ts';
import { Notice, type NoticeState } from '../layout/Notice.tsx';
import { addManagedApi, testApiSource } from './api.ts';

const URL_HINT = 'https://api.example.com/v1/tracks or weather-maps.json'; // URL pattern

// Test (throw-away row) or Add (stored row, tested, then enabled). The token is write-only:
// sent once, cleared from the form, never shown again.
export function SourceForm() {
  const { t } = useTranslation('admin');
  const [sourceAlias, setSourceAlias] = useState('');
  const [sourceDomain, setSourceDomain] = useState<ApiAdapterDomain>('vessel');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceToken, setSourceToken] = useState('');
  const [sourcePreview, setSourcePreview] = useState<string | null>(null);
  const [sourceFeedback, setSourceFeedback] = useState<NoticeState>(null);
  const [sourceBusy, setSourceBusy] = useState<'test' | 'add' | null>(null);

  const handleTestSource = async () => {
    if (!sourceUrl.trim()) {
      setSourceFeedback({ type: 'err', msg: t('sources.urlToTest') });
      return;
    }
    setSourceBusy('test');
    setSourcePreview(null);
    setSourceFeedback(null);
    try {
      const result = await testApiSource(sourceUrl.trim(), sourceToken, sourceDomain);
      setSourcePreview(JSON.stringify(result, null, 2).slice(0, 800));
      setSourceFeedback({
        type: 'ok',
        msg: t('sources.reachable'),
      });
    } catch (err) {
      setSourceFeedback({ type: 'err', msg: readableError(err) });
    } finally {
      setSourceBusy(null);
    }
  };

  const handleAddSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceAlias.trim()) {
      setSourceFeedback({
        type: 'err',
        msg: t('sources.aliasMissing'),
      });
      return;
    }
    if (!sourceUrl.trim()) {
      setSourceFeedback({ type: 'err', msg: t('sources.urlRequired') });
      return;
    }
    setSourceBusy('add');
    setSourceFeedback(null);
    const token = sourceToken;
    setSourceToken(''); // write-only: gone from the form whatever the outcome
    try {
      const msg = await addManagedApi({
        alias: sourceAlias.trim(),
        domain: sourceDomain,
        endpointUrl: sourceUrl.trim(),
        authToken: token,
      });
      setSourceFeedback({ type: 'ok', msg });
      setSourceAlias('');
      setSourceUrl('');
      setSourcePreview(null);
    } catch (err) {
      setSourceFeedback({ type: 'err', msg: readableError(err) });
    } finally {
      setSourceBusy(null);
    }
  };

  return (
    <section className="p-4 space-y-2.5">
      <div>
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
          {t('sources.formTitle')}
        </h3>
        <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
          {t('sources.formIntro')}
        </p>
      </div>

      <form onSubmit={handleAddSource} className="space-y-2">
        <div className="grid grid-cols-5 gap-2">
          <input
            type="text"
            placeholder={t('sources.aliasPlaceholder')}
            aria-label={t('sources.aliasLabel')}
            value={sourceAlias}
            onChange={(e) => setSourceAlias(e.target.value)}
            className="col-span-3 px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
          />
          <select
            value={sourceDomain}
            onChange={(e) => setSourceDomain(e.target.value as ApiAdapterDomain)}
            aria-label={t('sources.domainLabel')}
            className="col-span-2 px-2 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
          >
            <option value="vessel">{t('sources.domain.vessel')}</option>
            <option value="helicopter">{t('sources.domain.helicopter')}</option>
            <option value="metocean">{t('sources.domain.metocean')}</option>
          </select>
        </div>

        <input
          type="text"
          placeholder={URL_HINT}
          aria-label={t('sources.urlLabel')}
          value={sourceUrl}
          onChange={(e) => setSourceUrl(e.target.value)}
          className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
        />

        <input
          type="password"
          autoComplete="off"
          aria-label={t('sources.tokenLabel')}
          placeholder={t('sources.tokenPlaceholder')}
          value={sourceToken}
          onChange={(e) => setSourceToken(e.target.value)}
          className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
        />

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={sourceBusy !== null}
            onClick={handleTestSource}
            className="px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            {sourceBusy === 'test' ? t('sources.testing') : t('sources.test')}
          </button>
          <button
            type="submit"
            disabled={sourceBusy !== null}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
          >
            <Plus aria-hidden className="w-3.5 h-3.5" />
            {sourceBusy === 'add' ? t('sources.adding') : t('sources.add')}
          </button>
        </div>
      </form>

      <Notice notice={sourceFeedback} className="p-2" />

      {sourcePreview && (
        <pre className="p-2.5 rounded-md bg-slate-100 dark:bg-[#090E1A] border border-slate-200 dark:border-slate-800 text-[10px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto max-h-40">
          {sourcePreview}
        </pre>
      )}
    </section>
  );
}
