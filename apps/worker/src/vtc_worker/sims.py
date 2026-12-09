"""SIMS vessel JSON adapter (DL-05, tier 2): one GET per poll interval (default 3 s, floor 1 s),
~120-150 vessels per answer, normalised by vtc_domain.sims and emitted as one batch.

Based on FreeFeedAdapter (clock, sleep, resolver, transport, safe_fetch use). Polls never overlap:
the loop awaits each request (timeout 80% of the interval) before it sleeps the rest of the
interval. The login (config `auth_mode`) is vtc_api.net.oauth.AccessTokens: tokens stay in memory,
a rotated refresh token goes to the database through `ctx.refresh`. A refresh token the IdP
rejects ends the run with `needs_reconnect` (source health); the supervisor retries with backoff
and picks up a reconnect from the database, so there is no tight loop and no restart needed.
"""

import functools
import json
import os

import structlog
from vtc_api.net.oauth import AccessTokens, OAuthError, SimsConfig
from vtc_api.net.safe_fetch import EgressSettings, safe_fetch
from vtc_api.sources import POLL_FLOOR_S
from vtc_domain.sims import normalize_sims

from vtc_worker.adapters import AdapterContext
from vtc_worker.free_feeds import MAX_BYTES, RATE_LIMITED, FeedError, FreeFeedAdapter

log = structlog.get_logger("vtc_worker.sims")
TIMEOUT_SHARE = 0.8  # of the poll interval: a poll is over before the next one starts


class SimsAdapter(FreeFeedAdapter):
    kind = "sims_json"
    min_interval_s = POLL_FLOOR_S["sims_json"]  # 1 s
    default_interval_s = 3

    async def handle(self, ctx: AdapterContext, cfg: SimsConfig, payload: object) -> int:
        """One poll's JSON: emit the tracks, return the dropped row count. Base Station Health
        (vtc_worker.base_stations) polls the same way and overrides only this."""
        parsed = normalize_sims(payload, source_id=str(ctx.source.id), time_mode=cfg.time_mode)
        if parsed is None:
            raise FeedError("malformed_payload")
        tracks, dropped = parsed
        ctx.emit(tracks)
        return dropped

    async def run(self, ctx: AdapterContext) -> None:
        src = ctx.source
        cfg = SimsConfig.model_validate(src.config)
        interval = src.poll_interval_s or self.default_interval_s
        if interval < self.min_interval_s:
            raise ValueError(f"poll_interval_s must be >= {self.min_interval_s} s for {self.kind}")
        if not src.endpoint_url:
            raise FeedError("no_endpoint")
        fetch = functools.partial(
            safe_fetch, settings=ctx.egress or EgressSettings(), resolver=self._resolver,
            transport=self._transport,
        )  # fmt: skip
        tokens = AccessTokens(
            cfg, fetch, secrets_key=os.environ.get("SECRETS_KEY", ""),
            client_secret_enc=src.secret_enc, store=ctx.refresh,
        )  # fmt: skip
        timeout = interval * TIMEOUT_SHARE
        dropped_before = 0
        while True:
            started = self._clock()
            resp = None
            for attempt in (1, 2):  # a 401 gets one fresh token
                try:
                    bearer = await tokens.bearer()
                except OAuthError as exc:
                    raise FeedError(
                        "needs_reconnect" if exc.reconnect else f"oauth_{exc}"
                    ) from None
                resp = await fetch(
                    src.endpoint_url, max_bytes=MAX_BYTES, connect_timeout=timeout,
                    read_timeout=timeout, total_timeout=timeout,
                    headers={"Authorization": f"Bearer {bearer}"} if bearer else None,
                )  # fmt: skip
                if resp.status_code != 401 or not bearer or attempt == 2:
                    break
                tokens.invalidate()
            assert resp is not None
            if resp.status_code in RATE_LIMITED:
                raise FeedError(f"rate_limited (HTTP {resp.status_code})")
            if not 200 <= resp.status_code < 300:
                raise FeedError(f"http_{resp.status_code}")
            try:
                payload = json.loads(resp.content)
            except ValueError:
                payload = None
            dropped = await self.handle(ctx, cfg, payload)
            if dropped != dropped_before:  # not every 3 s
                log.warning("sims_rows_dropped", source=src.alias, dropped=dropped)
                dropped_before = dropped
            await self._sleep(max(0.0, interval - (self._clock() - started)))
