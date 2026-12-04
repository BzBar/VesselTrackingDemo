import { Plus } from 'lucide-react';
import { useState } from 'react';
import { readableError } from '../../api/client.ts';
import type { ApiAdapterDomain } from '../../types/tracking.ts';
import { Notice, type NoticeState } from '../layout/Notice.tsx';
import { addManagedApi, testApiSource } from './api.ts';

// Test (throw-away row) or Add (stored row, tested, then enabled). The token is write-only:
// sent once, cleared from the form, never shown again.
export function SourceForm() {
  const [sourceAlias, setSourceAlias] = useState('');
  const [sourceDomain, setSourceDomain] = useState<ApiAdapterDomain>('vessel');
  const [sourceUrl, setSourceUrl] = useState('');
  const [sourceToken, setSourceToken] = useState('');
  const [sourcePreview, setSourcePreview] = useState<string | null>(null);
  const [sourceFeedback, setSourceFeedback] = useState<NoticeState>(null);
  const [sourceBusy, setSourceBusy] = useState<'test' | 'add' | null>(null);

  const handleTestSource = async () => {
    if (!sourceUrl.trim()) {
      setSourceFeedback({ type: 'err', msg: 'Please enter an endpoint URL to test.' });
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
        msg: 'Endpoint reachable. Enter an Alias and click Add to Manage APIs.',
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
        msg: 'Alias is required so this API can appear in Manage APIs.',
      });
      return;
    }
    if (!sourceUrl.trim()) {
      setSourceFeedback({ type: 'err', msg: 'Endpoint URL is required.' });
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
          1. Test and Add API from source
        </h3>
        <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
          Test an AIS, ADS-B, Weather Radar, or MetOcean JSON endpoint and assign an Alias to
          register it in Manage APIs.
        </p>
      </div>

      <form onSubmit={handleAddSource} className="space-y-2">
        <div className="grid grid-cols-5 gap-2">
          <input
            type="text"
            placeholder="Alias (required)"
            aria-label="Alias"
            value={sourceAlias}
            onChange={(e) => setSourceAlias(e.target.value)}
            className="col-span-3 px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
          />
          <select
            value={sourceDomain}
            onChange={(e) => setSourceDomain(e.target.value as ApiAdapterDomain)}
            aria-label="API source domain"
            className="col-span-2 px-2 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
          >
            <option value="vessel">Vessel AIS</option>
            <option value="helicopter">Helicopter ADS-B</option>
            <option value="metocean">MetOcean / Radar</option>
          </select>
        </div>

        <input
          type="text"
          placeholder="https://api.example.com/v1/tracks or weather-maps.json"
          aria-label="Endpoint URL"
          value={sourceUrl}
          onChange={(e) => setSourceUrl(e.target.value)}
          className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
        />

        <input
          type="password"
          autoComplete="off"
          aria-label="API token"
          placeholder="Optional Bearer / API token (write-only)"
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
            {sourceBusy === 'test' ? 'Testing...' : 'Test Source'}
          </button>
          <button
            type="submit"
            disabled={sourceBusy !== null}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-50 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            {sourceBusy === 'add' ? 'Adding...' : 'Add to Manage APIs'}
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
