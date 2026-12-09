"""Base station health adapter (DL-11): the SIMS poller (login, egress, health) with a different
payload. It produces no tracks: each poll writes the station list to Redis with a TTL for
`GET /api/v1/base-stations` and emits an empty batch (a healthy poll)."""

import json
from datetime import UTC, datetime

from vtc_api.base_stations import KEY
from vtc_api.net.oauth import SimsConfig
from vtc_api.sources import POLL_FLOOR_S
from vtc_domain.base_stations import normalize_base_stations

from vtc_worker.adapters import AdapterContext
from vtc_worker.free_feeds import FeedError
from vtc_worker.sims import SimsAdapter

TTL_POLLS = 3  # the list outlives this many missed polls
MIN_TTL_S = 60


class BaseStationAdapter(SimsAdapter):
    kind = "base_station_health"
    min_interval_s = POLL_FLOOR_S["base_station_health"]  # 10 s
    default_interval_s = 60

    async def handle(self, ctx: AdapterContext, cfg: SimsConfig, payload: object) -> int:
        now = datetime.now(UTC)
        parsed = normalize_base_stations(payload, time_mode=cfg.time_mode, now=now)
        if parsed is None or ctx.redis is None:
            raise FeedError("malformed_payload" if parsed is None else "no_redis")
        stations, dropped = parsed
        ttl = max(MIN_TTL_S, TTL_POLLS * (ctx.source.poll_interval_s or self.default_interval_s))
        value = json.dumps({"stations": stations, "updatedAt": now.isoformat()})
        await ctx.redis.set(f"{KEY}{ctx.source.id}", value, ex=ttl)
        ctx.emit([])
        return dropped
