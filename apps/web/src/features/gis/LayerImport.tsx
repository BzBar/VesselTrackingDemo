import { FileUp, Globe } from 'lucide-react';
import { useRef, useState } from 'react';
import { readableError } from '../../api/client.ts';
import { Notice, type NoticeState } from '../layout/Notice.tsx';
import { addArcGisLayer, loadSampleShapefile, uploadShapefile } from './actions.ts';

// Shapefile import (parsed here, stored via the API) and ArcGIS service attach.
export function LayerImport() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [shpStatus, setShpStatus] = useState<NoticeState>(null);
  const [shpBusy, setShpBusy] = useState(false);
  const [arcgisUrl, setArcgisUrl] = useState(
    'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer',
  );
  const [arcgisBusy, setArcgisBusy] = useState(false);
  const [arcgisError, setArcgisError] = useState<string | null>(null);

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setShpBusy(true);
    setShpStatus(null);
    try {
      await uploadShapefile(files);
      setShpStatus({ type: 'ok', msg: 'WGS84 Shapefile layer imported onto Thailand map.' });
    } catch (err) {
      setShpStatus({ type: 'err', msg: readableError(err) });
    } finally {
      setShpBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleArcGisSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!arcgisUrl.trim()) return;
    setArcgisBusy(true);
    setArcgisError(null);
    try {
      setArcgisError(await addArcGisLayer(arcgisUrl.trim()));
    } catch (err) {
      setArcgisError(readableError(err));
    } finally {
      setArcgisBusy(false);
    }
  };

  return (
    <>
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
            Import Shapefile (.shp WGS84)
          </h3>
          <span className="text-[11px] font-mono text-slate-500">EPSG:4326 only</span>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".shp,.dbf,.prj,.zip"
          onChange={(e) => handleFilesSelected(e.target.files)}
          className="hidden"
        />

        <button
          type="button"
          disabled={shpBusy}
          onClick={() => fileInputRef.current?.click()}
          className="w-full py-4 px-3 border border-dashed border-slate-300 dark:border-slate-700 rounded-md hover:border-sky-500 dark:hover:border-cyan-500 bg-slate-50 dark:bg-[#090E1A] flex flex-col items-center justify-center gap-1.5 text-center transition-colors"
        >
          <FileUp className="w-4 h-4 text-sky-600 dark:text-cyan-400" />
          <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
            {shpBusy ? 'Parsing WGS84 Shapefile...' : 'Select .shp (+ .dbf/.prj) or .zip'}
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            Validates WGS84 coordinates and rejects projected CRS
          </span>
        </button>

        <button
          type="button"
          disabled={shpBusy}
          onClick={() => {
            setShpBusy(true);
            setShpStatus(null);
            loadSampleShapefile()
              .then(() =>
                setShpStatus({
                  type: 'ok',
                  msg: 'Loaded generated binary WGS84 Gulf Pipeline .shp layer.',
                }),
              )
              .catch((err) =>
                setShpStatus({
                  type: 'err',
                  msg: readableError(err),
                }),
              )
              .finally(() => setShpBusy(false));
          }}
          className="w-full px-3 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
        >
          Load Sample Gulf Corridor (.shp)
        </button>

        <Notice notice={shpStatus} className="p-2.5" />
      </div>

      {/* ArcGIS Enterprise Connector */}
      <div className="p-4 space-y-3">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]">
          ArcGIS Enterprise Map / Feature Service
        </h3>
        <form onSubmit={handleArcGisSubmit} className="space-y-2">
          <input
            type="url"
            placeholder="https://.../arcgis/rest/services/.../MapServer"
            value={arcgisUrl}
            onChange={(e) => setArcgisUrl(e.target.value)}
            className="w-full px-3 py-1.5 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
          />
          <button
            type="submit"
            disabled={arcgisBusy}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 hover:opacity-90 disabled:opacity-50"
          >
            <Globe className="w-3.5 h-3.5" />
            {arcgisBusy ? 'Probing ArcGIS REST...' : 'Attach ArcGIS Service Layer'}
          </button>
        </form>
        <Notice notice={arcgisError ? { type: 'err', msg: arcgisError } : null} />
      </div>
    </>
  );
}
