import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { useEffect } from 'react';
import { can, type Me } from '../../api/auth.ts';
import { restoreFleetFilter } from '../../stores/fleetFilter.ts';
import { restoreGeofenceVisibility } from '../../stores/geofenceVisibility.ts';
import { restoreWeatherLayers, useLayers } from '../../stores/layers.ts';
import { useMapStore } from '../../stores/map.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { alertsQuery } from '../alerts/api.ts';
import { geofencesQuery } from '../geofences/api.ts';
import { useGeofences } from '../geofences/store.ts';
import { layersQuery, toOverlay } from '../gis/actions.ts';
import { restoreBasemapChoice } from '../gis/basemaps.ts';
import { bookmarksQuery, importLegacyBookmarks } from '../gis/bookmarks.ts';
import { sampleQuery, sourcesQuery, toManaged } from '../sources/api.ts';
import { useSources } from '../sources/store.ts';

const pickData = (results: UseQueryResult<TrackAsset[]>[]) => results.map((r) => r.data);

// Feeds the server state (TanStack Query) into the stores the map and the lists read outside
// React, and keeps the alert list loaded for the map's alert rings. Renders nothing, so a refetch
// re-renders only this.
export function ServerSync({ me }: { me: Me }) {
  const geofences = useQuery({ ...geofencesQuery, enabled: can(me, 'map:view') }).data;
  useQuery({ ...alertsQuery, enabled: can(me, 'alerts:view') });
  const layers = useQuery({ ...layersQuery, enabled: can(me, 'map:view') }).data;
  const bookmarks = useQuery({ ...bookmarksQuery, enabled: can(me, 'bookmarks:personal') }).data;
  const sources = useQuery({ ...sourcesQuery, enabled: can(me, 'data_sources:manage') }).data;
  const enabled = (sources ?? []).filter((s) => s.enabled);
  const samples = useQueries({ queries: enabled.map(sampleQuery), combine: pickData });

  useEffect(() => restoreBasemapChoice(me.id), [me.id]);
  useEffect(() => restoreWeatherLayers(me.id), [me.id]);
  useEffect(() => restoreFleetFilter(me.id), [me.id]);
  useEffect(() => restoreGeofenceVisibility(me.id), [me.id]);

  useEffect(() => {
    if (geofences) useGeofences.setState({ geofences });
  }, [geofences]);

  useEffect(() => {
    if (!layers) return;
    // Visibility and opacity are this browser's view settings: keep them across refetches.
    useLayers.setState((s) => {
      const local = new Map(s.gisLayers.map((l) => [l.id, l]));
      return {
        gisLayers: layers.map((l) => {
          const prev = local.get(l.id);
          const next = toOverlay(l);
          return prev ? { ...next, visible: prev.visible, opacity: prev.opacity } : next;
        }),
      };
    });
  }, [layers]);

  useEffect(() => {
    if (!bookmarks) return;
    useMapStore.setState({ extentBookmarks: bookmarks });
    // Errors keep the old key: the import retries on the next load.
    importLegacyBookmarks(bookmarks).catch(() => undefined);
  }, [bookmarks]);

  useEffect(() => {
    if (!sources) return;
    const tracks = new Map(enabled.map((s, i) => [s.id, samples[i]]));
    useSources.setState((st) => ({
      managedApis: [
        ...sources.map((s) => toManaged(s, tracks.get(s.id))),
        ...st.managedApis.filter((m) => m.local),
      ],
    }));
  }, [sources, samples]); // `enabled` derives from `sources`

  return null;
}
