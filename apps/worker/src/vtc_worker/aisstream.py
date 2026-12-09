"""aisstream.io vessel adapter (DL-04, tier 1: free). One WebSocket per source, subscribed to the
bounding box in config; the API key comes from `secret_enc` (Fernet, SECRETS_KEY).

config: {"bbox": [lat_min, lon_min, lat_max, lon_max]} (default: Thailand). endpoint_url is only
for tests: it defaults to aisstream.io and must pass the egress allowlist like any other host.
A closed or rejected stream (bad key) raises; the supervisor shows it as source health and
restarts the adapter with backoff. Positions merge with static data per MMSI and go out once a
second.
"""

import asyncio
import os
from contextlib import aclosing
from typing import Any

import structlog
from pydantic import BaseModel, ConfigDict
from vtc_api.net.aisstream import DEFAULT_BBOX, URL, AisStreamError, messages, open_key
from vtc_api.net.safe_fetch import EgressSettings, Resolver, system_resolve
from vtc_domain.aisstream import normalize_aisstream
from vtc_domain.models import NormalizedTrack

from vtc_worker.adapters import AdapterContext, Bbox

log = structlog.get_logger("vtc_worker.aisstream")
FLUSH_S = 1.0


class AisStreamConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    bbox: Bbox = DEFAULT_BBOX


class AisStreamAdapter:
    kind = "aisstream"

    def __init__(self, *, resolver: Resolver = system_resolve) -> None:
        self._resolver = resolver  # tests

    async def run(self, ctx: AdapterContext) -> None:
        cfg = AisStreamConfig.model_validate(ctx.source.config)
        key = open_key(ctx.source.secret_enc, os.environ.get("SECRETS_KEY", ""))
        pending: dict[str, NormalizedTrack] = {}  # latest position per MMSI since the last flush
        statics: dict[str, dict[str, Any]] = {}

        async def flush() -> None:
            while True:
                await asyncio.sleep(FLUSH_S)
                if pending:  # healthy while data flows
                    ctx.emit(list(pending.values()))
                    pending.clear()

        flusher = asyncio.create_task(flush())
        try:
            async with aclosing(
                messages(
                    key,
                    cfg.bbox,
                    ctx.egress or EgressSettings(),
                    url=ctx.source.endpoint_url or URL,
                    resolver=self._resolver,
                )
            ) as stream:
                log.info("aisstream_connecting", source=ctx.source.alias)
                async for msg in stream:
                    track = normalize_aisstream(msg, source_id=str(ctx.source.id), statics=statics)
                    if track:
                        pending[track.identifier] = track
            raise AisStreamError("closed")
        finally:
            flusher.cancel()
            await asyncio.gather(flusher, return_exceptions=True)
