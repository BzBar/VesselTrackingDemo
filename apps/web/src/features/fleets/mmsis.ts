export const MAX_MMSIS = 2000;

// "123456789, 987654321\n..." -> unique 9-digit MMSIs, in order; or a message naming the problem.
// The API checks the same rules (vtc_api.fleets.parse_mmsis).
export function parseMmsis(text: string): string[] | string {
  const found = [...new Set(text.split(/[\s,;]+/).filter(Boolean))];
  const bad = found.find((m) => !/^\d{9}$/.test(m));
  if (bad) return `Not a 9-digit MMSI: ${bad.slice(0, 20)}`;
  if (found.length > MAX_MMSIS) return `At most ${MAX_MMSIS} MMSIs per fleet`;
  return found;
}
