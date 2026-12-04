// Leaflet renders string tooltip/popup content as HTML: wrap server/user text so it stays text.
export function plainText(text: string): HTMLElement {
  const el = document.createElement('span');
  el.textContent = text;
  return el;
}
