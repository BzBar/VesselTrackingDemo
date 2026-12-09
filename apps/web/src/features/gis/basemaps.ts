import { queryOptions, useMutation } from '@tanstack/react-query';
import type { Me } from '../../api/auth.ts';
import { api, call, ME_KEY, queryClient } from '../../api/client.ts';
import { optimistic } from '../../api/optimistic.ts';
import type { components } from '../../api/schema';
import { setBasemap } from '../../stores/map.ts';

export type Basemap = components['schemas']['BasemapOut'];
export const BASEMAPS_KEY = ['basemaps'];

export const basemapsQuery = queryOptions({
  queryKey: BASEMAPS_KEY,
  queryFn: async () =>
    (await call(api.GET('/api/v1/basemaps', { params: { query: { limit: 200 } } }))).items,
  // shortcut: other browsers see admin changes on focus or within 60 s; live push is T-207/T-306.
  refetchInterval: 60_000,
  refetchOnWindowFocus: true,
});

// Precedence: the user's pick, then the current theme's default, then the "any" (theme null)
// default, then the first by label. The API keeps one default per theme bucket (incl. "any").
export function resolveBasemap(
  list: Basemap[],
  chosen: string | null,
  isDark: boolean,
): Basemap | undefined {
  const theme = isDark ? 'dark' : 'light';
  return (
    list.find((b) => b.id === chosen) ??
    list.find((b) => b.is_default && b.theme === theme) ??
    list.find((b) => b.is_default && b.theme == null) ??
    list[0]
  );
}

// Per user on this browser (nothing sensitive). The store is cleared on sign-out.
const choiceKey = (userId: string) => `vtc_basemap_${userId}`;

export function chooseBasemap(id: string | null) {
  setBasemap(id);
  const userId = queryClient.getQueryData<Me | null>(ME_KEY)?.id;
  if (!userId) return;
  if (id) window.localStorage.setItem(choiceKey(userId), id);
  else window.localStorage.removeItem(choiceKey(userId));
}

// An unknown id (deleted basemap, edited storage) just falls back in resolveBasemap.
export const restoreBasemapChoice = (userId: string) =>
  setBasemap(window.localStorage.getItem(choiceKey(userId)));

const body = ({ id: _id, ...b }: Basemap) => ({ ...b, label: b.label.trim(), url: b.url.trim() });
const path = (id: string) => ({ params: { path: { basemap_id: id } } });

export const useCreateBasemap = () =>
  useMutation({
    mutationFn: (b: Basemap) => call(api.POST('/api/v1/basemaps', { body: body(b) })),
    ...optimistic<Basemap, Basemap>(BASEMAPS_KEY, (bs, b) => [...bs, b]),
  });

export const useUpdateBasemap = () =>
  useMutation({
    mutationFn: (b: Basemap) =>
      call(api.PUT('/api/v1/basemaps/{basemap_id}', { ...path(b.id), body: body(b) })),
    ...optimistic<Basemap, Basemap>(BASEMAPS_KEY, (bs, b) =>
      bs.map((x) => (x.id === b.id ? b : x)),
    ),
  });

export const useDeleteBasemap = () =>
  useMutation({
    mutationFn: (id: string) => call(api.DELETE('/api/v1/basemaps/{basemap_id}', path(id))),
    ...optimistic<Basemap, string>(BASEMAPS_KEY, (bs, id) => bs.filter((b) => b.id !== id)),
  });
