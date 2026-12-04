// Label/value rows for Leaflet popups. textContent only: values come from feeds (XSS).
export function popupRows(rows: Array<[string, string]>): HTMLElement {
  const grid = document.createElement('div');
  grid.className = 'pt-1.5 border-t border-slate-200 dark:border-slate-700 space-y-1';
  for (const [label, value] of rows) {
    const row = document.createElement('div');
    row.className = 'flex items-center justify-between gap-3 text-[11px]';
    const k = document.createElement('span');
    k.className = 'opacity-65';
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'font-mono tabular-nums text-right';
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    grid.appendChild(row);
  }
  return grid;
}
