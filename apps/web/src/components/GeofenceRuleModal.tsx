import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDialog } from './useDialog.ts';
import { parseMmsis } from '../features/fleets/mmsis.ts';
import { DEFAULT_GEOFENCE_STYLE, geofencePathOptions } from '../features/geofences/style.ts';
import type {
  AlertSeverity,
  GeofenceGeometry,
  GeofenceRuleType,
  GeofenceStyle,
  GeofenceTargetMode,
  GeofenceZone,
} from '../types/tracking.ts';

interface GeofenceRuleModalProps {
  initialGeometry: GeofenceGeometry;
  initialZone?: GeofenceZone | null;
  fleets: Array<{ id: string; name: string }>;
  vesselTypes: Array<{ id: string; name: string; colour: string }>;
  onSave: (zone: GeofenceZone) => void;
  onCancel: () => void;
  saving?: boolean;
  error?: string | null; // server rejection (e.g. 422), shown above the buttons
}

const ZONE_COLORS = ['#EF4444', '#06B6D4', '#F59E0B', '#8B5CF6', '#10B981'];
const segment = (on: boolean) =>
  `px-2 py-1 text-xs font-medium rounded transition-colors ${
    on
      ? 'bg-white dark:bg-dark-raised text-slate-900 dark:text-slate-100 shadow-xs'
      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
  }`;
const DASHES: GeofenceStyle['dash'][] = ['solid', 'dashed', 'dotted'];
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
  fleets,
  vesselTypes,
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
    initialZone?.targetMode ?? 'all',
  );
  // Fleet / Vessel type: ids picked from the lists. Specific vessels: the MMSI text.
  const [targetValues, setTargetValues] = useState<string[]>(
    initialZone && initialZone.targetMode !== 'by_asset_list' ? initialZone.targetValues : [],
  );
  const [mmsiText, setMmsiText] = useState(
    initialZone?.targetMode === 'by_asset_list' ? initialZone.targetValues.join('\n') : '',
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [maxSpeedKts, setMaxSpeedKts] = useState<number>(initialZone?.maxSpeedKts ?? 12);
  const [maxLoiterMinutes, setMaxLoiterMinutes] = useState<number>(
    initialZone?.maxLoiterMinutes ?? 5,
  );
  const [severity, setSeverity] = useState<AlertSeverity>(initialZone?.severity ?? 'warning');
  const [color, setColor] = useState<string>(initialZone?.color ?? '#06B6D4');
  const [style, setStyle] = useState<GeofenceStyle>(initialZone?.style ?? DEFAULT_GEOFENCE_STYLE);
  const patchStyle = (p: Partial<GeofenceStyle>) => setStyle((s) => ({ ...s, ...p }));

  const preview = geofencePathOptions({ color, enabled: true, style } as GeofenceZone);

  const toggleTargetValue = (val: string) => {
    setTargetValues((prev) =>
      prev.includes(val) ? prev.filter((item) => item !== val) : [...prev, val],
    );
  };

  const pickList: Array<{ id: string; name: string; colour?: string }> =
    targetMode === 'by_group' ? fleets : vesselTypes;

  const handleModeChange = (nextMode: GeofenceTargetMode) => {
    setTargetMode(nextMode);
    setTargetValues([]);
    setProblem(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    let values = targetValues;
    if (targetMode === 'by_asset_list') {
      const parsed = parseMmsis(mmsiText);
      if (typeof parsed === 'string') return setProblem(parsed);
      values = parsed;
    }
    if (targetMode !== 'all' && values.length === 0) return setProblem(t('rule.pickOne'));
    const trimmedName = name.trim() || t('rule.unnamed');
    onSave({
      id: initialZone?.id ?? `gf-${Date.now()}`,
      name: trimmedName,
      description: description.trim(),
      geometry: initialGeometry,
      source: initialZone?.source ?? 'drawn',
      ruleType,
      targetMode,
      targetValues: targetMode === 'all' ? [] : values,
      maxSpeedKts: ruleType === 'speed_limit' ? maxSpeedKts : undefined,
      maxLoiterMinutes: ruleType === 'loiter_limit' ? maxLoiterMinutes : undefined,
      severity,
      enabled: initialZone?.enabled ?? true,
      color,
      style,
    });
  };

  return (
    <div className="fixed inset-0 z-[1000] bg-slate-950/60 flex items-center justify-center p-4">
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        className="w-full max-w-lg rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-dark-panel shadow-xl overflow-hidden"
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-white/10 flex items-center justify-between">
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
                className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500 dark:focus:ring-cyan-500"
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
                className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100"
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
                className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100"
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
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100"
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
                  className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100"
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
              className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 bg-slate-100 dark:bg-dark-canvas rounded-md border border-slate-200 dark:border-white/10"
            >
              {TARGET_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={targetMode === mode}
                  onClick={() => handleModeChange(mode)}
                  className={`px-2 py-1.5 text-xs font-medium rounded transition-colors ${
                    targetMode === mode
                      ? 'bg-white dark:bg-dark-raised text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {t(`targetMode.${mode}`)}
                </button>
              ))}
            </div>
          </div>

          {(targetMode === 'by_group' || targetMode === 'by_type') && (
            <div className="border border-slate-200 dark:border-white/10 rounded-md p-3 bg-slate-50 dark:bg-dark-canvas max-h-40 overflow-y-auto ops-scroll space-y-1.5">
              {pickList.map((item) => (
                <label
                  key={item.id}
                  className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={targetValues.includes(item.id)}
                    onChange={() => toggleTargetValue(item.id)}
                    className="rounded border-slate-300 dark:border-white/10"
                  />
                  {item.colour && (
                    <span
                      aria-hidden
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: item.colour }}
                    />
                  )}
                  <span>{item.name}</span>
                </label>
              ))}
              {pickList.length === 0 && (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {t(targetMode === 'by_group' ? 'rule.noFleets' : 'rule.noVesselTypes')}
                </p>
              )}
            </div>
          )}

          {targetMode === 'by_asset_list' && (
            <textarea
              aria-label={t('targetMode.by_asset_list')}
              placeholder={t('rule.mmsisPlaceholder')}
              rows={3}
              value={mmsiText}
              onChange={(e) => setMmsiText(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono rounded-md border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100"
            />
          )}

          {problem && (
            <p role="alert" className="text-[11px] text-rose-700 dark:text-rose-300">
              {problem}
            </p>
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
                className="w-full px-3 py-1.5 text-xs rounded-md border border-slate-300 dark:border-white/10 bg-white dark:bg-dark-canvas text-slate-900 dark:text-slate-100"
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
                        ? 'ring-2 ring-offset-2 ring-slate-900 dark:ring-white dark:ring-offset-dark-panel scale-110'
                        : 'opacity-75 hover:opacity-100'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>

          <div>
            <div id={`${id}-style`} className={LABEL}>
              {t('rule.style.title')}
            </div>
            <div role="group" aria-labelledby={`${id}-style`} className="space-y-2 py-1">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex gap-1 p-1 bg-slate-100 dark:bg-dark-canvas rounded-md">
                  {[true, false].map((on) => (
                    <button
                      key={String(on)}
                      type="button"
                      aria-pressed={style.fill === on}
                      onClick={() => patchStyle({ fill: on })}
                      className={segment(style.fill === on)}
                    >
                      {t(on ? 'rule.style.fill' : 'rule.style.noFill')}
                    </button>
                  ))}
                </div>
                {style.fill && (
                  <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                    {t('rule.style.fillOpacity')}
                    <input
                      type="range"
                      min={0}
                      max={0.6}
                      step={0.05}
                      value={style.fillOpacity}
                      onChange={(e) => patchStyle({ fillOpacity: Number(e.target.value) })}
                    />
                  </label>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  {t('rule.style.weight')}
                  <input
                    type="range"
                    min={1}
                    max={6}
                    step={1}
                    value={style.weight}
                    onChange={(e) => patchStyle({ weight: Number(e.target.value) })}
                  />
                  <span className="w-3 tabular-nums">{style.weight}</span>
                </label>
                <div className="flex gap-1 p-1 bg-slate-100 dark:bg-dark-canvas rounded-md">
                  {DASHES.map((d) => (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={style.dash === d}
                      onClick={() => patchStyle({ dash: d })}
                      className={segment(style.dash === d)}
                    >
                      {t(`rule.style.${d}`)}
                    </button>
                  ))}
                </div>
              </div>
              <svg
                role="img"
                aria-label={t('rule.style.preview')}
                width="100%"
                height="40"
                className="rounded-md bg-slate-100 dark:bg-dark-canvas"
              >
                <rect
                  x="3%"
                  y="8"
                  width="94%"
                  height="24"
                  rx="3"
                  stroke={color}
                  strokeWidth={preview.weight}
                  strokeDasharray={preview.dashArray as string | undefined}
                  strokeLinecap={preview.lineCap}
                  fill={preview.fill ? color : 'none'}
                  fillOpacity={preview.fillOpacity}
                />
              </svg>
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
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-white/10">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 text-xs font-medium rounded-md border border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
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
