"""SIMS adapter (DL-05) against a fake IdP + fake SIMS API behind the real safe_fetch (no Docker,
no internet). Time is a fake clock: the adapter's and the supervisor's sleeps advance it."""

import asyncio
import json
import uuid
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qsl
from zoneinfo import ZoneInfo

import httpx
import pytest
from cryptography.fernet import Fernet
from test_free_feeds import Clock, public_ip
from test_supervisor import settle, source
from vtc_api.net.safe_fetch import EgressSettings
from vtc_worker.adapters import AdapterContext, Source, TrackAdapter, TrackQueue
from vtc_worker.sims import SimsAdapter
from vtc_worker.supervisor import Supervisor

EGRESS = EgressSettings(egress_allowlist=["sims.example", "idp.example"])
ROW = {
    "VESSEL_NAME": "SINGH DEIY 2", "SIMS_VESSEL_TYPE": 74, "AIS_ID": 242424242,
    "RECORD_TIME": "2026-12-09T18:49:28-06:00", "LATITUDE": 12.569992, "LONGITUDE": 100.909582,
    "SOG": 6.5, "COG": 241.9, "HEADING": 0, "ORIENT": 242, "isOldData": False,
}  # fmt: skip
SIMS = "https://sims.example/api/vessels"
TOKEN = "https://idp.example/token"
CFG = {
    "auth_mode": "oauth2_browser",
    "authorize_url": "https://idp.example/authorize",
    "token_url": TOKEN,
    "client_id": "cid",
    "scope": "api offline_access",
}


def reply(status: int, body: Any = None) -> httpx.Response:
    """A raw stream like a real transport (json= is pre-read, safe_fetch streams)."""
    return httpx.Response(status, stream=httpx.ByteStream(json.dumps(body).encode()))


class World:
    """Fake IdP (/token) and SIMS (/api/vessels) in one MockTransport handler."""

    def __init__(self, clock: Clock) -> None:
        self.clock = clock
        self.valid_refresh = {"r1"}
        self.minted = 0
        self.token_times: list[float] = []
        self.sims_times: list[float] = []
        self.sims_auth: list[str | None] = []
        self.timeouts: list[float] = []
        self.sims_statuses: list[int] = []  # popped per call; empty = 200
        self.body: Any = [ROW]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            self.token_times.append(self.clock())
            form = dict(parse_qsl(request.content.decode()))
            if form["grant_type"] == "refresh_token":
                if form["refresh_token"] not in self.valid_refresh:
                    return reply(400, {"error": "invalid_grant"})
                self.valid_refresh.discard(form["refresh_token"])
            self.minted += 1
            self.valid_refresh.add(f"r{self.minted + 1}")
            return reply(200, {
                "access_token": f"access-{self.minted}", "expires_in": 3600,
                "refresh_token": f"r{self.minted + 1}",
            })  # fmt: skip
        self.sims_times.append(self.clock())
        self.sims_auth.append(request.headers.get("authorization"))
        self.timeouts.append(request.extensions["timeout"]["read"])
        status = self.sims_statuses.pop(0) if self.sims_statuses else 200
        if status != 200:
            return reply(status)
        return reply(200, self.body)


class MemStore:
    def __init__(self, value: bytes | None) -> None:
        self.value = value
        self.saved: list[bytes] = []

    async def load(self) -> bytes | None:
        return self.value

    async def save(self, token_enc: bytes) -> None:
        self.value = token_enc
        self.saved.append(token_enc)


@pytest.fixture
def fernet(monkeypatch: pytest.MonkeyPatch) -> Fernet:
    key = Fernet.generate_key()
    monkeypatch.setenv("SECRETS_KEY", key.decode())
    return Fernet(key)


def adapter_class(world: World) -> type[TrackAdapter]:
    class Mocked(SimsAdapter):
        def __init__(self) -> None:
            super().__init__(
                transport=httpx.MockTransport(world), resolver=public_ip,
                sleep=world.clock.sleep, clock=world.clock,
            )  # fmt: skip

    return Mocked


def sims(config: dict[str, Any] | None = None, **kw: Any) -> Source:
    return source(
        "sims_json", endpoint_url=SIMS, config=config if config is not None else CFG, **kw
    )


def context(src: Source, store: MemStore | None) -> AdapterContext:
    return AdapterContext(
        src, TrackQueue(1000), EGRESS, refresh_stores=(lambda _: store) if store else None
    )


async def run_until(world: World, ctx: AdapterContext, polls: int) -> None:
    task = asyncio.create_task(adapter_class(world)().run(ctx))
    await settle(lambda: len(world.sims_times) >= polls or task.done(), steps=2000)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


async def test_polls_every_3_seconds_with_a_timeout_below_the_interval(fernet: Fernet) -> None:
    world = World(Clock())
    store = MemStore(fernet.encrypt(b"r1"))
    ctx = context(sims(), store)
    await run_until(world, ctx, polls=3)
    assert world.sims_times[:3] == [1000.0, 1003.0, 1006.0]  # default 3 s, never overlapping
    assert all(t < 3 for t in world.timeouts)
    assert set(world.sims_auth) == {"Bearer access-1"} and len(world.token_times) == 1
    batch = ctx._queue.get_nowait()
    (t,) = batch
    assert (t.identifier, t.name, t.vessel_type, t.heading_deg) == (
        "242424242",
        "SINGH DEIY 2",
        74,
        242,
    )
    assert t.ts == datetime(2026, 12, 9, 18, 49, 28, tzinfo=UTC)
    assert t.ts.astimezone(ZoneInfo("Asia/Bangkok")).isoformat() == "2026-12-10T01:49:28+07:00"
    assert ctx.last_ok_at is not None


async def test_the_rotated_refresh_token_is_saved_encrypted(fernet: Fernet) -> None:
    world = World(Clock())
    store = MemStore(fernet.encrypt(b"r1"))
    await run_until(world, context(sims(), store), polls=2)
    assert fernet.decrypt(store.value or b"") == b"r2" and len(store.saved) == 1
    assert b"r2" not in (store.value or b"")


async def test_no_auth_sends_no_authorization_header_and_honours_the_interval(
    fernet: Fernet,
) -> None:
    world = World(Clock())
    await run_until(world, context(sims({"time_mode": "as_is"}, poll_interval_s=1), None), polls=2)
    assert world.sims_auth[:2] == [None, None] and world.token_times == []
    assert world.sims_times[1] - world.sims_times[0] == 1.0 and world.timeouts[0] == 0.8


async def test_a_401_gets_one_fresh_token_then_the_poll_goes_through(fernet: Fernet) -> None:
    world = World(Clock())
    world.sims_statuses = [401]
    ctx = context(sims(), MemStore(fernet.encrypt(b"r1")))
    await run_until(world, ctx, polls=2)
    assert world.sims_auth[:2] == ["Bearer access-1", "Bearer access-2"]
    assert ctx._queue.qsize() >= 1


@pytest.mark.parametrize(
    ("status", "body", "error"),
    [
        (500, None, "FeedError: http_500"),
        (429, None, "FeedError: rate_limited (HTTP 429)"),
        (200, {"not": "a list"}, "FeedError: malformed_payload"),
    ],
)
async def test_upstream_errors_reach_health(
    fernet: Fernet, status: int, body: Any, error: str
) -> None:
    world = World(Clock())
    world.sims_statuses, world.body = [status], body
    errors: list[str | None] = []

    async def report(sid: uuid.UUID, state: str, ok: Any, err: str | None) -> None:
        errors.append(err)

    sup = Supervisor(
        {"sims_json": adapter_class(world)}, TrackQueue(10), report, egress=EGRESS,
        sleep=world.clock.sleep, refresh_stores=lambda _: MemStore(fernet.encrypt(b"r1")),
    )  # fmt: skip
    await sup.reconcile([sims()])
    await settle(lambda: len(errors) >= 1)
    await sup.stop_all()
    assert errors[0] == error


async def test_a_rejected_refresh_token_needs_reconnect_without_a_tight_loop_and_recovers(
    fernet: Fernet,
) -> None:
    world = World(Clock())
    world.valid_refresh = set()
    store = MemStore(fernet.encrypt(b"dead"))
    errors: list[str | None] = []
    queue = TrackQueue(100)

    async def report(sid: uuid.UUID, state: str, ok: Any, err: str | None) -> None:
        errors.append(err)

    sup = Supervisor(
        {"sims_json": adapter_class(world)}, queue, report, egress=EGRESS,
        sleep=world.clock.sleep, jitter=lambda: 1.0, refresh_stores=lambda _: store,
    )  # fmt: skip
    await sup.reconcile([sims()])
    await settle(lambda: len(world.token_times) >= 4, steps=2000)
    assert set(errors) == {"FeedError: needs_reconnect"} and world.sims_times == []
    gaps = [b - a for a, b in zip(world.token_times, world.token_times[1:], strict=False)]
    assert gaps[:3] == [1.0, 2.0, 4.0]  # the supervisor's backoff, not a hot loop
    world.valid_refresh = {"fresh"}  # the user reconnects: a new token appears in the store
    store.value = fernet.encrypt(b"fresh")
    await settle(lambda: queue.qsize() >= 1, steps=4000)
    await sup.stop_all()
    assert fernet.decrypt(store.value or b"") != b"dead"


async def test_tokens_and_secrets_are_not_in_errors_or_logs(
    fernet: Fernet, capsys: pytest.CaptureFixture[str]
) -> None:
    world = World(Clock())
    world.valid_refresh = set()
    errors: list[str | None] = []

    async def report(sid: uuid.UUID, state: str, ok: Any, err: str | None) -> None:
        errors.append(err)

    store = MemStore(fernet.encrypt(b"sekret-refresh"))
    sup = Supervisor(
        {"sims_json": adapter_class(world)}, TrackQueue(10), report, egress=EGRESS,
        sleep=world.clock.sleep, refresh_stores=lambda _: store,
    )  # fmt: skip
    await sup.reconcile([sims(secret_enc=fernet.encrypt(b"sekret-client"))])
    await settle(lambda: len(errors) >= 2)
    await sup.stop_all()
    out = capsys.readouterr()
    assert "sekret" not in json.dumps(errors) + out.out + out.err
