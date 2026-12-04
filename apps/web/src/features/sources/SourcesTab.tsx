import { ChevronDown, ChevronRight, FileText, Plus } from 'lucide-react';
import { useState } from 'react';
import { readableError } from '../../api/client.ts';
import { API_ADAPTER_CATALOG, FREE_LIVE_API_PRESETS } from '../../data/thailandFleetSeed.ts';
import type { FreeLiveApiPreset } from '../../types/tracking.ts';
import { Notice, type NoticeState } from '../layout/Notice.tsx';
import { addFreePresetToMap } from './api.ts';
import { ManagedList } from './ManagedList.tsx';
import { SourceForm } from './SourceForm.tsx';
import { useSources } from './store.ts';

// API Adapters (data_sources:manage): add/test, manage, free presets and schema docs.
export function SourcesTab() {
  const managedApis = useSources((s) => s.managedApis);
  const [liveFreeExpanded, setLiveFreeExpanded] = useState(false);
  const [schemasExpanded, setSchemasExpanded] = useState(false);
  const [freePresetBusyId, setFreePresetBusyId] = useState<string | null>(null);
  const [freePresetStatus, setFreePresetStatus] = useState<NoticeState>(null);
  const [expandedSchemaId, setExpandedSchemaId] = useState<string | null>(null);

  const handleAddFreePreset = async (preset: FreeLiveApiPreset) => {
    setFreePresetBusyId(preset.id);
    setFreePresetStatus(null);
    try {
      const msg = await addFreePresetToMap(preset, managedApis);
      setFreePresetStatus({ type: 'ok', msg });
    } catch (err) {
      setFreePresetStatus({ type: 'err', msg: readableError(err) });
    } finally {
      setFreePresetBusyId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto ops-scroll divide-y divide-slate-200 dark:divide-slate-800">
      <SourceForm />
      <ManagedList />
      <section className="p-4 space-y-2.5">
        <button
          type="button"
          onClick={() => setLiveFreeExpanded((v) => !v)}
          aria-expanded={liveFreeExpanded}
          className="w-full flex items-center justify-between gap-2 text-left group"
        >
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)] group-hover:text-sky-600 dark:group-hover:text-cyan-400 transition-colors">
            3. Live Free APIs list ({FREE_LIVE_API_PRESETS.length})
          </span>
          {liveFreeExpanded ? (
            <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
          )}
        </button>

        {liveFreeExpanded && (
          <div className="space-y-2.5 pt-1">
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Keyless AIS, ADS-B, Weather Radar, and MetOcean endpoints ready to overlay onto the
              map.
            </p>

            <Notice notice={freePresetStatus} />

            <div className="space-y-2">
              {FREE_LIVE_API_PRESETS.map((preset) => {
                const alreadyAdded = managedApis.some(
                  (m) => m.id === preset.id || (!m.local && m.alias === preset.defaultAlias),
                );
                const isBusy = freePresetBusyId === preset.id;
                const domainLabel =
                  preset.domain === 'vessel'
                    ? 'Vessel AIS'
                    : preset.domain === 'metocean'
                      ? 'Weather Radar / MetOcean'
                      : 'Aircraft / Heli ADS-B';
                return (
                  <div
                    key={preset.id}
                    className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090E1A] space-y-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {preset.name}
                      </div>
                      <div className="mt-0.5 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                        {domainLabel}
                        <span aria-hidden="true"> · </span>
                        Alias: {preset.defaultAlias}
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      {preset.description}
                    </p>
                    <button
                      type="button"
                      disabled={freePresetBusyId !== null}
                      onClick={() => handleAddFreePreset(preset)}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400 disabled:opacity-50 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {isBusy
                        ? 'Loading feed...'
                        : alreadyAdded
                          ? 'Refresh & Add into map'
                          : 'Add into map'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
      <section className="p-4 space-y-2.5">
        <button
          type="button"
          onClick={() => setSchemasExpanded((v) => !v)}
          aria-expanded={schemasExpanded}
          className="w-full flex items-center justify-between gap-2 text-left group"
        >
          <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)] group-hover:text-sky-600 dark:group-hover:text-cyan-400 transition-colors">
            4. Support Standard API Schemas docs ({API_ADAPTER_CATALOG.length})
          </span>
          {schemasExpanded ? (
            <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
          )}
        </button>

        {schemasExpanded && (
          <div className="space-y-2.5 pt-1">
            <p className="text-[11px] text-slate-600 dark:text-slate-400">
              Supported maritime AIS, aviation ADS-B, Weather Radar, and MetOcean JSON schemas
              normalized by the proxy adapter.
            </p>

            <div className="space-y-2.5">
              {API_ADAPTER_CATALOG.map((adapter) => {
                const isExpanded = expandedSchemaId === adapter.id;
                return (
                  <div
                    key={adapter.id}
                    className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#090E1A] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                        {adapter.name}
                      </span>
                      <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                        {adapter.protocol}
                      </span>
                    </div>

                    <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                      {adapter.domain}
                      <span aria-hidden="true"> · </span>
                      Auth: {adapter.authScheme}
                    </div>

                    <p className="text-[11px] text-slate-600 dark:text-slate-400">
                      {adapter.description}
                    </p>

                    <div className="text-[10px] font-mono text-slate-500 truncate">
                      {adapter.defaultEndpoint}
                    </div>

                    <ul className="pt-1 space-y-0.5 text-[10px] font-mono text-slate-600 dark:text-slate-300">
                      {adapter.mappedFields.map((mapping) => (
                        <li key={mapping}>{mapping}</li>
                      ))}
                    </ul>

                    <button
                      type="button"
                      onClick={() => setExpandedSchemaId(isExpanded ? null : adapter.id)}
                      className="inline-flex items-center gap-1 pt-1 text-[11px] font-medium text-sky-600 dark:text-cyan-400 hover:underline"
                    >
                      <FileText className="w-3 h-3" />
                      {isExpanded ? 'Hide Sample JSON Schema' : 'View Sample JSON Schema'}
                    </button>

                    {isExpanded && (
                      <pre className="p-2 rounded bg-white dark:bg-[#0F172A] border border-slate-200 dark:border-slate-800 text-[10px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto">
                        {JSON.stringify(adapter.samplePayload, null, 2)}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
