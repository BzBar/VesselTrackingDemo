import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDialog } from './useDialog.ts';
import type {
  AlertSeverity,
  AssetType,
  FleetGroup,
  GeofenceGeometry,
  GeofenceRuleType,
  GeofenceTargetMode,
  GeofenceZone,
  TrackAsset,
} from '../types/tracking.ts';

interface GeofenceRuleModalProps {
  initialGeometry: GeofenceGeometry;
  initialZone?: GeofenceZone | null;
  assets: TrackAsset[];
  onSave: (zone: GeofenceZone) => void;
  onCancel: () => void;
  saving?: boolean;
  error?: string | null; // server rejection (e.g. 422), shown above the buttons
}

const ALL_TYPES: AssetType[] = [
  'PSV',
  'AHTS',
  'Crew Boat',
  'Tanker',
  'Patrol',
  'S-92A',
  'S-76D',
  'AW139',
];

const ALL_GROUPS: FleetGroup[] = [
  'PTTEP Offshore Supply',
  'Chevron Gulf Logistics',
  'Songkhla Heli Wing',
  'U-Tapao Aviation Ops',
  'Third-Party Transit',
  'Royal Thai Navy',
];

const ZONE_COLORS = ['#EF4444', '#06B6D4', '#F59E0B', '#8B5CF6', '#10B981'];
const RULE_TYPES: GeofenceRuleType[] = [
  'exclusion_breach',
  'entry_exit',
  'speed_limit',
  'loiter_limit',
];
const TARGET_MODES: GeofenceTargetMode[] = ['all', 'by_group', 'by_type', 'by_asset_list'];
const LABEL = 'block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1';

export function GeofenceRuleModal({
  initialGeometry,
  initialZone,
  assets,
  onSave,
  onCancel,
  saving = false,
  error = null,
}: GeofenceRuleModalProps) {
  const { t } = useTranslation('ops');
  const id = useId();
  const dialog = useDialog(onCancel);
  const [name, setName] = useState(initialZone?.name ?? t('rule.defaultName'));
  const [description, setDescription] = useState(
    initialZone?.description ?? t('rule.defaultDescription'),
  );
  const [ruleType, setRuleType] = useState<GeofenceRuleType>(
    initialZone?.ruleType ?? 'exclusion_breach',
  );
  const [targetMode, setTargetMode] = useState<GeofenceTargetMode>(
    initialZone?.targetMode ?? 'by_group',
  );
  const [targetValues, setTargetValues] = useState<string[]>(
    initialZone?.targetValues ?? ['Third-Party Transit'],
  );
  const [maxSpeedKts, setMaxSpeedKts] = useState<number>(initialZone?.maxSpeedKts ?? 12);
  const [maxLoiterMinutes, setMaxLoiterMinutes] = useState<number>(
    initialZone?.maxLoiterMinutes ?? 5,
  );
  const [severity, setSeverity] = useState<AlertSeverity>(initialZone?.severity ?? 'warning');
  const [color, setColor] = useState<string>(initialZone?.color ?? '#06B6D4');

  const toggleTargetValue = (val: string) => {
    setTargetValues((prev) =>
      prev.includes(val) ? prev.filter((item) => item !== val) : [...prev, val],
    );
  };

  const handleModeChange = (nextMode: GeofenceTargetMode) => {
    setTargetMode(nextMode);
    if (nextMode === 'all') {
      setTargetValues([]);
    } else if (nextMode === 'by_type') {
      setTargetValues(['Tanker']);
    } else if (nextMode === 'by_group') {
      setTargetValues(['Third-Party Transit']);
    } else {
      setTargetValues(assets[0] ? [assets[0].id] : []);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim() || t('rule.unnamed');
    onSave({
      id: initialZone?.id ?? `gf-${Date.now()}`,
      name: trimmedName,
      description: description.trim(),
      geometry: initialGeometry,
      source: initialZone?.source ?? 'drawn',
      ruleType,
      targetMode,
      targetValues: targetMode === 'all' ? [] : targetValues,
      maxSpeedKts: ruleType === 'speed_limit' ? maxSpeedKts : undefined,
      maxLoiterMinutes: ruleType === 'loiter_limit' ? maxLoiterMinutes : undefined,
      severity,
      enabled: initialZone?.enabled ?? true,
      color,
    });
  };

  return (
    <div className="fixed inset-0 z-[1000] bg-slate-950/60 flex items-center justify-center p-4">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        className="w-full max-w-lg rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F172A] shadow-xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2
              id={`${id}-title`}
              className="text-base font-semibold text-slate-900 dark:text-slate-100 font-[var(--font-display)]"
            >
              {initialZone ? t('rule.editTitle') : t('rule.newTitle')}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400">
              {initialGeometry.kind === 'circle'
                ? t('rule.circleZone', { radius: initialGeometry.radiusNm.toFixed(1) })
                : t('rule.polygonZone', { count: (initialGeometry.rings[0]?.length ?? 1) - 1 })}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label={t('close')}
            title={t('close')}
            className="p-1.5 rounded text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X aria-hidden className="w-4 h-4" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className="p-5 space-y-4 max-h-[80vh] overflow-y-auto ops-scroll"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${id}-name`} className={LABEL}>
                {t('rule.name')}
              </label>
              <input
                id={`${id}-name`}
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:focus:ring-cyan-500"
              />
            </div>

            <div>
              <label htmlFor={`${id}-severity`} className={LABEL}>
                {t('rule.severity')}
              </label>
              <select
                id={`${id}-severity`}
                value={severity}
                onChange={(e) => setSeverity(e.target.value as AlertSeverity)}
                className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
              >
                <option value="critical">{t('severity.critical')}</option>
                <option value="warning">{t('severity.warning')}</option>
                <option value="info">{t('severity.info')}</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${id}-trigger`} className={LABEL}>
                {t('rule.trigger')}
              </label>
              <select
                id={`${id}-trigger`}
                value={ruleType}
                onChange={(e) => setRuleType(e.target.value as GeofenceRuleType)}
                className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
              >
                {RULE_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {t(`ruleType.${type}`)}
                  </option>
                ))}
              </select>
            </div>

            {ruleType === 'speed_limit' && (
              <div>
                <label htmlFor={`${id}-speed`} className={LABEL}>
                  {t('rule.maxSpeed')}
                </label>
                <input
                  id={`${id}-speed`}
                  type="number"
                  min={1}
                  max={180}
                  step={0.5}
                  value={maxSpeedKts}
                  onChange={(e) => setMaxSpeedKts(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
                />
              </div>
            )}

            {ruleType === 'loiter_limit' && (
              <div>
                <label htmlFor={`${id}-dwell`} className={LABEL}>
                  {t('rule.maxDwell')}
                </label>
                <input
                  id={`${id}-dwell`}
                  type="number"
                  min={0.1}
                  max={240}
                  step={0.1}
                  value={maxLoiterMinutes}
                  onChange={(e) => setMaxLoiterMinutes(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
                />
              </div>
            )}
          </div>

          <div>
            <div
              id={`${id}-mode`}
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
            >
              {t('rule.targetMode')}
            </div>
            <div
              role="group"
              aria-labelledby={`${id}-mode`}
              className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 bg-slate-100 dark:bg-[#090E1A] rounded-md border border-slate-200 dark:border-slate-800"
            >
              {TARGET_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={targetMode === mode}
                  onClick={() => handleModeChange(mode)}
                  className={`px-2 py-1.5 text-xs font-medium rounded transition-colors ${
                    targetMode === mode
                      ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {t(`targetMode.${mode}`)}
                </button>
              ))}
            </div>
          </div>

          {targetMode !== 'all' && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 bg-slate-50 dark:bg-[#090E1A] max-h-40 overflow-y-auto ops-scroll space-y-1.5">
              {targetMode === 'by_group' &&
                ALL_GROUPS.map((grp) => (
                  <label
                    key={grp}
                    className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={targetValues.includes(grp)}
                      onChange={() => toggleTargetValue(grp)}
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span>{grp}</span>
                  </label>
                ))}

              {targetMode === 'by_type' &&
                ALL_TYPES.map((type) => (
                  <label
                    key={type}
                    className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={targetValues.includes(type)}
                      onChange={() => toggleTargetValue(type)}
                      className="rounded border-slate-300 dark:border-slate-700"
                    />
                    <span className="font-mono">{type}</span>
                  </label>
                ))}

              {targetMode === 'by_asset_list' &&
                assets.map((asset) => (
                  <label
                    key={asset.id}
                    className="flex items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={targetValues.includes(asset.id)}
                        onChange={() => toggleTargetValue(asset.id)}
                        className="rounded border-slate-300 dark:border-slate-700"
                      />
                      <span>{asset.name}</span>
                    </span>
                    <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                      {asset.callsign}
                    </span>
                  </label>
                ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-4">
            <div className="flex-1">
              <label htmlFor={`${id}-description`} className={LABEL}>
                {t('rule.description')}
              </label>
              <input
                id={`${id}-description`}
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#090E1A] text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <div id={`${id}-color`} className={LABEL}>
                {t('rule.color')}
              </div>
              <div
                role="group"
                aria-labelledby={`${id}-color`}
                className="flex items-center gap-1.5 py-1"
              >
                {ZONE_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={c}
                    aria-pressed={color === c}
                    onClick={() => setColor(c)}
                    style={{ backgroundColor: c }}
                    className={`w-5 h-5 rounded-full transition-transform ${
                      color === c
                        ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-[#0F172A] scale-110'
                        : 'opacity-75 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-2 rounded-md text-[11px] border bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300"
            >
              {error}
            </div>
          )}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium rounded-md bg-sky-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-sky-700 dark:hover:bg-cyan-400"
            >
              {saving ? t('saving') : t('rule.save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
