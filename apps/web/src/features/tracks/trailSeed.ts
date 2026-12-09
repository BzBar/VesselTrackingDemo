import { api, call } from '../../api/client.ts';
import { seedTrails } from '../../stores/tracks.ts';

const MAX_IDS = 500; // the endpoint's cap

// Asks the server for the last minutes of these tracks (one dot per minute) and seeds the store.
// A failure is dropped: the dots then build up from live reports.
export async function loadTrails(ids: string[]): Promise<boolean> {
  try {
    for (let i = 0; i < ids.length; i += MAX_IDS) {
      const { trails } = await call(
        api.GET('/api/v1/tracks/trails', {
          params: { query: { ids: ids.slice(i, i + MAX_IDS).join(',') } },
        }),
      );
      seedTrails(trails);
    }
    return true;
  } catch {
    return false;
  }
}
