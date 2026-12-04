// VITE_API_BASE_URL empty (default) = same origin; the Vite dev server proxies /api to the API.
export const apiUrl = (path: string): string =>
  `${(import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')}${path}`;
