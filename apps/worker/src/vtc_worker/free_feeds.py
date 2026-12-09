"""Free public ADS-B feeds (T-203): `opensky` (OpenSky Network) and `adsb_v2` (ADSB.lol v2).

Off by default: a source polls only while a System Admin keeps it enabled (data_sources:manage),
and config `auto_off_minutes` switches it off again (audited as a system action). Lowest fusion
tier of the live feeds (adapters.FUSION_TIER). Attribution for the UI: vtc_api.sources.

Each poll is one safe_fetch GET (egress allowlist, size cap, timeouts) and one emitted batch.
Any failure raises a typed error, so the supervisor reports it (sanitised) and backs off
exponentially with jitter; the stored `next_poll_at` keeps every restart (also of the worker) at
least one poll interval, or the provider's Retry-After (bounded), after the previous request:
never a tight loop.
"""

import asyncio
import json
import math
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import httpx
import structlog
from pydantic import BaseModel, ConfigDict, Field
from vtc_api.net.safe_fetch import EgressSettings, Resolver, safe_fetch, system_resolve
from vtc_api.sources import POLL_FLOOR_S
from vtc_domain.normalizers import normalize_adsb_v2, normalize_opensky
from vtc_domain.spatial import haversine_distance_nm

from vtc_worker.adapters import AdapterContext, Batch, Bbox

log = structlog.get_logger("vtc_worker.free_feeds")
THAILAND: tuple[float, float, float, float] = (5.5, 96.5, 20.5, 106.0)  # legacy Thailand FIR box
MAX_BYTES = 2 * 1024 * 1024
MAX_TRACKS = 2000  # per poll, same bound as the simulator
MAX_RETRY_AFTER_S = 3600.0
RATE_LIMITED = (429, 503)


class FeedConfig(BaseModel):
    """data_sources.config of `opensky` / `adsb_v2`. Interval: data_sources.poll_interval_s."""

    model_config = ConfigDict(extra="forbid")
    bbox: Bbox = THAILAND  # lat/lon min, lat/lon max; tracks outside are dropped
    auto_off_minutes: float | None = Field(default=None, gt=0)


class FeedError(Exception):
    """Health text for upstream failures: a code and numbers only, never a URL or body."""


def retry_after(headers: httpx.Headers) -> float | None:
    """Seconds from Retry-After or OpenSky's X-Rate-Limit-Retry-After-Seconds, capped."""
    raw = headers.get("retry-after") or headers.get("x-rate-limit-retry-after-seconds")
    try:
        seconds = float(raw or "")
    except ValueError:
        return None  # shortcut: HTTP-date form ignored (interval + supervisor backoff still apply)
    return min(max(seconds, 0.0), MAX_RETRY_AFTER_S) if math.isfinite(seconds) else None


class FreeFeedAdapter:
    kind: str
    min_interval_s: int  # provider floor: shorter poll_interval_s is refused (API refuses it too)
    default_interval_s: int

    def __init__(
        self,
        *,
        transport: httpx.AsyncBaseTransport | None = None,  # tests only
        resolver: Resolver = system_resolve,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.time,  # epoch: deadlines are stored across restarts
    ) -> None:
        self._transport, self._resolver, self._sleep, self._clock = (
            transport,
            resolver,
            sleep,
            clock,
        )

    def default_url(self, bbox: tuple[float, float, float, float]) -> str:
        raise NotImplementedError

    def normalize(self, payload: Any, source_id: str, ts: datetime) -> Batch | None:
        """Tracks, or None when the payload is not this provider's shape."""
        raise NotImplementedError

    async def run(self, ctx: AdapterContext) -> None:
        src = ctx.source
        cfg = FeedConfig.model_validate(src.config)
        interval = src.poll_interval_s or self.default_interval_s
        if interval < self.min_interval_s:
            raise ValueError(f"poll_interval_s must be >= {self.min_interval_s} s for {self.kind}")
        url = src.endpoint_url or self.default_url(cfg.bbox)
        # Epoch deadlines in ctx's store (Redis): a restart or an edit keeps them. The countdown
        # starts on the first run after enabling and restarts when auto_off_minutes changes.
        minutes = cfg.auto_off_minutes
        off_at = math.inf
        if minutes:
            off_at = await ctx.set_deadline(
                f"off_at:{minutes:g}", self._clock() + minutes * 60, nx=True
            )
        next_poll_at = await ctx.deadline("next_poll_at") or 0.0
        while True:
            now = self._clock()
            if now >= off_at:
                log.info("source_auto_off", source=src.alias, minutes=minutes)
                await ctx.disable("auto_off")
                return  # the supervisor drops this run
            if now < next_poll_at:
                await self._sleep(min(next_poll_at, off_at) - now)
                continue
            next_poll_at = await ctx.set_deadline("next_poll_at", now + interval)
            # T-205 hook: OpenSky credentials from src.secret_enc as a Bearer header; anonymous now.
            resp = await safe_fetch(
                url,
                settings=ctx.egress or EgressSettings(),
                max_bytes=MAX_BYTES,
                resolver=self._resolver,
                transport=self._transport,
            )
            if resp.status_code in RATE_LIMITED:
                wait = retry_after(resp.headers)
                if wait is not None:
                    await ctx.set_deadline("next_poll_at", max(next_poll_at, now + wait))
                hint = f", retry in {wait:.0f} s" if wait is not None else ""
                raise FeedError(f"rate_limited (HTTP {resp.status_code}){hint}")
            if not 200 <= resp.status_code < 300:
                raise FeedError(f"http_{resp.status_code}")
            try:
                payload = json.loads(resp.content)
            except ValueError:
                payload = None
            tracks = self.normalize(payload, str(src.id), datetime.now(UTC))
            if tracks is None:
                raise FeedError("malformed_payload")
            la0, lo0, la1, lo1 = cfg.bbox
            batch = [t for t in tracks if la0 <= t.lat <= la1 and lo0 <= t.lon <= lo1]
            ctx.emit(batch)
            log.info("feed_polled", source=src.alias, tracks=len(batch))  # >= 5 s apart: cheap


class OpenSkyAdapter(FreeFeedAdapter):
    """GET /api/states/all?lamin..lomax. https://openskynetwork.github.io/opensky-api/rest.html:
    anonymous data has 10 s time resolution (the floor) and 400 credits/day; the Thailand box
    (142 sq deg) costs 3 credits, so the 60 s default lasts ~2 h before 429 +
    X-Rate-Limit-Retry-After-Seconds."""

    kind = "opensky"
    min_interval_s = POLL_FLOOR_S["opensky"]  # 10 s
    default_interval_s = 60

    def default_url(self, bbox: tuple[float, float, float, float]) -> str:
        query = httpx.QueryParams(
            dict(zip(("lamin", "lomin", "lamax", "lomax"), bbox, strict=True))
        )
        return f"https://opensky-network.org/api/states/all?{query}"

    def normalize(self, payload: Any, source_id: str, ts: datetime) -> Batch | None:
        if not isinstance(payload, dict) or not isinstance(payload.get("states", 0), list | None):
            return None  # `"states": null` is an empty sky
        return normalize_opensky(payload, source_id=source_id, ts=ts, limit=MAX_TRACKS)


class AdsbV2Adapter(FreeFeedAdapter):
    """GET /v2/point/{lat}/{lon}/{radius_nm} (radius <= 250). https://api.adsb.lol/docs: no key
    = 500 requests/day per IP, then 429 + Retry-After; ODbL 1.0 data. Floor 5 s, default 60 s
    (~8 h of quota). The shared normaliser also keeps only the legacy Thailand box."""

    kind = "adsb_v2"
    min_interval_s = POLL_FLOOR_S["adsb_v2"]  # 5 s
    default_interval_s = 60

    def default_url(self, bbox: tuple[float, float, float, float]) -> str:
        lat_min, lon_min, lat_max, lon_max = bbox
        lat, lon = (lat_min + lat_max) / 2, (lon_min + lon_max) / 2
        corner = max(
            haversine_distance_nm(lat, lon, la, lo) for la in bbox[::2] for lo in bbox[1::2]
        )
        return f"https://api.adsb.lol/v2/point/{lat}/{lon}/{min(250, math.ceil(corner))}"

    def normalize(self, payload: Any, source_id: str, ts: datetime) -> Batch | None:
        if not isinstance(payload, dict) or not isinstance(payload.get("ac", 0), list | None):
            return None
        return normalize_adsb_v2(payload, source_id=source_id, ts=ts, limit=MAX_TRACKS)


FREE_FEEDS: dict[str, type[FreeFeedAdapter]] = {a.kind: a for a in (OpenSkyAdapter, AdsbV2Adapter)}
