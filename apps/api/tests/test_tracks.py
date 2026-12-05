"""Live tracks: REST snapshot/detail and the /api/v1/ws gateway (T-207, SPEC §5.5, §6.2).

Real PostGIS + Redis via testcontainers (fixtures shared with test_auth). WebSocket tests run
the app under a real uvicorn server on a loopback port and connect with the `websockets` client.
Redis is written in the worker's schema (vtc_worker.fusion docstring).
"""

import asyncio
import json
import socket
import statistics
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest
import uvicorn
from api_settings import make_settings
from fastapi import WebSocketException
from redis.asyncio import Redis
from test_auth import (  # pytest fixtures: see per-file-ignores
    LifespanClient,
    client,
    login,
    logout,
    pg_url,
    redis_server,
    redis_url,
    settings,
)
from test_rbac import add_user
from vtc_api import auth, rbac, tracks
from vtc_api.app import create_app
from vtc_api.auth import CurrentUser
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

pytestmark = pytest.mark.integration
ORIGIN = "https://vtc.test"
WS = "/api/v1/ws"
TRACKS = "/api/v1/tracks"
GULF = [99.0, 6.0, 104.0, 14.0]  # west, south, east, north


def now_ms() -> int:
    return int(time.time() * 1000)


async def put_track(r: Redis, tid: str, lat: float, lon: float, **extra: str) -> None:
    """A `track:{id}` hash exactly as the worker's Lua writes it (all strings, "" = unknown)."""
    domain, identifier = tid.split(":", 1)
    fields: dict[Any, Any] = {  # redis-py's Mapping key type is invariant
        "id": tid,
        "domain": domain,
        "identifier": identifier,
        "source_id": "sim",
        "ts": str(now_ms()),
        "lat": str(lat),
        "lon": str(lon),
        "speed_kts": "12.5",
        "heading_deg": "",
        "altitude_ft": "",
        "callsign": "",
        "name": "",
        "nav_status": "",
        "destination": "",
        "stale": "0",
        **extra,
    }
    await r.hset(f"track:{tid}", mapping=fields)
    await r.geoadd("tracks:geo", (lon, lat, tid))


def upsert(tid: str, lat: float, lon: float, ts: int | None = None) -> dict[str, Any]:
    domain, identifier = tid.split(":", 1)
    return {
        "id": tid,
        "domain": domain,
        "identifier": identifier,
        "source_id": "sim",
        "ts": ts or now_ms(),
        "lat": lat,
        "lon": lon,
        "speed_kts": 10.0,
        "heading_deg": None,
        "altitude_ft": None,
        "callsign": None,
        "name": None,
        "nav_status": None,
        "destination": None,
    }


async def publish(
    r: Redis,
    upserts: list[dict[str, Any]] = [],  # noqa: B006 - never mutated
    stale: list[str] = [],  # noqa: B006
    removed: list[str] = [],  # noqa: B006
) -> None:
    message = {"ts": now_ms(), "upserts": upserts, "stale": stale, "removed": removed}
    await r.publish("tracks.delta", json.dumps(message))


@pytest.fixture
async def r(redis_url: str) -> AsyncIterator[Redis]:
    redis = Redis.from_url(redis_url, decode_responses=True)
    yield redis
    await redis.aclose()


@asynccontextmanager
async def serve(settings: dict[str, Any]) -> AsyncIterator[tuple[LifespanClient, str]]:
    """The app under uvicorn on a free loopback port; the httpx client runs the lifespan."""
    app = create_app(make_settings(**settings, allowed_hosts="vtc.test,127.0.0.1"))
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    config = uvicorn.Config(
        app, lifespan="off", log_config=None, log_level="warning", timeout_graceful_shutdown=1
    )
    server = uvicorn.Server(config)
    async with client(app) as c:
        task = asyncio.create_task(server.serve(sockets=[sock]))
        while not server.started:
            await asyncio.sleep(0.01)
        try:
            yield c, f"ws://127.0.0.1:{sock.getsockname()[1]}{WS}"
        finally:
            server.should_exit = True
            await task


@pytest.fixture
async def app_url(settings: dict[str, Any]) -> AsyncIterator[tuple[LifespanClient, str]]:
    async with serve(settings) as served:
        yield served


async def viewer(c: httpx.AsyncClient, pg_url: str, *roles: str) -> str:
    """Signs a new user in on `c`; returns the session cookie."""
    r = await login(c, await add_user(pg_url, *(roles or ("viewer",))))
    assert r.status_code == 200
    return c.cookies["vtc_session"]


def ws(url: str, cookie: str | None, origin: str | None = ORIGIN) -> connect:
    headers = {"Cookie": f"vtc_session={cookie}"} if cookie else {}
    if origin:
        headers["Origin"] = origin
    return connect(url, additional_headers=headers, proxy=None, max_size=None)


async def recv(sock: ClientConnection, timeout: float = 3.0) -> dict[str, Any]:
    message: dict[str, Any] = json.loads(await asyncio.wait_for(sock.recv(), timeout))
    return message


async def subscribe(
    sock: ClientConnection, bbox: list[float] = GULF, **filters: str
) -> dict[str, Any]:
    await sock.send(json.dumps({"type": "subscribe", "bbox": bbox, "filters": filters}))
    snapshot = await recv(sock)
    assert snapshot["type"] == "tracks.snapshot"
    return snapshot


def ids(tracks: list[dict[str, Any]]) -> set[str]:
    return {t["id"] for t in tracks}


async def test_subscribe_sends_snapshot_of_tracks_inside_bbox(
    app_url: tuple[LifespanClient, str], pg_url: str, r: Redis
) -> None:
    c, url = app_url
    await put_track(r, "vessel:inside", 10.0, 100.0, heading_deg="45", name="MV One")
    await put_track(r, "helicopter:h1", 7.0, 101.0, altitude_ft="1500.5", stale="1")
    await put_track(r, "vessel:outside", 20.0, 100.0)
    await r.hset("track:vessel:broken", mapping={"id": "vessel:broken", "lat": "x"})
    await r.geoadd("tracks:geo", (100.5, 10.5, "vessel:broken"))
    await r.geoadd("tracks:geo", (100.6, 10.6, "vessel:gone"))  # hash expired, geo not yet
    async with ws(url, await viewer(c, pg_url)) as sock:
        snapshot = await subscribe(sock)
        assert ids(snapshot["tracks"]) == {"vessel:inside", "helicopter:h1"}
        assert snapshot["removed"] == [] and snapshot["truncated"] is False
        one = next(t for t in snapshot["tracks"] if t["id"] == "vessel:inside")
        assert (one["lat"], one["lon"], one["speed_kts"], one["heading_deg"]) == (10, 100, 12.5, 45)
        assert (one["name"], one["callsign"], one["stale"]) == ("MV One", None, False)
        heli = next(t for t in snapshot["tracks"] if t["id"] == "helicopter:h1")
        assert (heli["altitude_ft"], heli["stale"], heli["domain"]) == (1500.5, True, "helicopter")
        # Domain filter
        snapshot = await subscribe(sock, domain="helicopter")
        assert ids(snapshot["tracks"]) == {"helicopter:h1"}
        assert snapshot["removed"] == ["vessel:inside"]


@pytest.mark.parametrize("case", ["no_session", "wrong_origin", "no_origin", "no_permission"])
async def test_handshake_rejected(
    app_url: tuple[LifespanClient, str], pg_url: str, case: str
) -> None:
    c, url = app_url
    cookie = await viewer(c, pg_url, *(["nonexistent"] if case == "no_permission" else []))
    socket_args = {
        "no_session": (None, ORIGIN),
        "wrong_origin": (cookie, "https://evil.test"),
        "no_origin": (cookie, None),
        "no_permission": (cookie, ORIGIN),
    }[case]
    with pytest.raises(InvalidStatus) as rejected:
        async with ws(url, *socket_args):
            pass
    assert rejected.value.response.status_code == 403


async def test_deltas_throttled_coalesced_and_filtered(
    app_url: tuple[LifespanClient, str], pg_url: str, r: Redis
) -> None:
    c, url = app_url
    await put_track(r, "vessel:a", 10.0, 100.0)
    async with ws(url, await viewer(c, pg_url)) as sock:
        await subscribe(sock)
        for i in range(10):  # 10 reports in ~1 s, plus one outside the bbox
            await publish(r, [upsert("vessel:a", 10.0, 100.0 + i / 100), upsert("vessel:x", 30, 1)])
            await asyncio.sleep(0.1)
        await publish(r, stale=["vessel:a", "vessel:unknown"])
        received, times = [], []
        deadline = time.monotonic() + 2.5
        while time.monotonic() < deadline:
            try:
                received.append(await recv(sock, deadline - time.monotonic()))
            except TimeoutError:
                break
            times.append(time.monotonic())
        assert received and len(received) <= 3
        assert all(b - a >= 0.8 for a, b in zip(times, times[1:], strict=False))
        upserts = [u for m in received for u in m["upserts"]]
        assert {u["id"] for u in upserts} == {"vessel:a"}
        assert len(upserts) <= len(received)  # coalesced: one per track per message
        assert upserts[-1]["lon"] == pytest.approx(100.09)
        assert received[-1]["stale"] == ["vessel:a"]


async def test_bbox_move_sends_only_inside_and_reports_leaving(
    app_url: tuple[LifespanClient, str], pg_url: str, r: Redis
) -> None:
    c, url = app_url
    await put_track(r, "vessel:west", 10.0, 99.5)
    await put_track(r, "vessel:east", 10.0, 103.5)
    async with ws(url, await viewer(c, pg_url)) as sock:
        assert ids((await subscribe(sock))["tracks"]) == {"vessel:west", "vessel:east"}
        moved = await subscribe(sock, [102.0, 6.0, 106.0, 14.0])
        assert ids(moved["tracks"]) == {"vessel:east"}
        assert moved["removed"] == ["vessel:west"]
        # West moves only outside: nothing sent. East sails out: removed. New one enters.
        await publish(
            r,
            [
                upsert("vessel:west", 10.0, 99.6),
                upsert("vessel:east", 10.0, 101.0),
                upsert("vessel:new", 9.0, 104.0),
            ],
        )
        delta = await recv(sock)
        assert delta["type"] == "tracks.delta"
        assert ids(delta["upserts"]) == {"vessel:new"}
        assert delta["removed"] == ["vessel:east"]
        await publish(r, removed=["vessel:new", "vessel:west"])
        assert (await recv(sock))["removed"] == ["vessel:new"]


async def test_session_revoked_closes_socket(
    app_url: tuple[LifespanClient, str], pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tracks, "REVALIDATE_S", 0.2)
    c, url = app_url
    async with ws(url, await viewer(c, pg_url)) as sock:
        await subscribe(sock)
        await asyncio.sleep(0.5)  # still signed in: still open
        assert (await logout(c)).status_code == 204
        with pytest.raises(ConnectionClosed) as closed:
            await recv(sock)
        assert closed.value.rcvd is not None and closed.value.rcvd.code == 4401


@pytest.mark.parametrize(
    ("frames", "code"),
    [
        ([json.dumps({"type": "ping"})] * 25, 1008),
        (["x" * 5000], 1009),
        ([b"\x00"], 1003),
    ],
)
async def test_abusive_client_closed(
    app_url: tuple[LifespanClient, str], pg_url: str, frames: list[str | bytes], code: int
) -> None:
    c, url = app_url
    async with ws(url, await viewer(c, pg_url)) as sock:
        with pytest.raises(ConnectionClosed) as closed:
            for frame in frames:
                await sock.send(frame)
            while True:
                await recv(sock)
        assert closed.value.rcvd is not None and closed.value.rcvd.code == code


async def test_invalid_messages_answered_with_error(
    app_url: tuple[LifespanClient, str], pg_url: str
) -> None:
    c, url = app_url
    async with ws(url, await viewer(c, pg_url)) as sock:
        for bad in [
            "not json",
            json.dumps({"type": "subscribe", "bbox": [100, 10, 99, 12]}),  # west > east
            json.dumps({"type": "subscribe", "bbox": [0, 0, 90, 10]}),  # too wide
            json.dumps({"type": "subscribe", "bbox": GULF, "filters": {"x": 1}}),
            json.dumps({"type": "nope"}),
        ]:
            await sock.send(bad)
            assert (await recv(sock))["type"] == "error"
        await sock.send(json.dumps({"type": "ping"}))
        assert await recv(sock) == {"type": "pong"}


USER = CurrentUser(
    id=uuid.uuid4(), email="u@vtc.test", display_name="U", roles=["viewer"], session_id="s"
)


class StuckSocket:
    """A client that stopped reading: every send blocks."""

    async def send_text(self, text: str) -> None:
        await asyncio.Event().wait()


async def test_slow_consumer_coalesces_then_closes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(tracks, "SEND_TIMEOUT_S", 0.2)
    conn = tracks.Conn(StuckSocket(), Redis(), USER)  # type: ignore[arg-type]
    conn.sub = tracks.Subscribe(type="subscribe", bbox=(99, 6, 104, 14))
    for i in range(50):
        d = tracks.parse_delta(
            json.dumps(
                {"upserts": [upsert("vessel:a", 10, 100 + i / 100)], "stale": [], "removed": []}
            )
        )
        assert d is not None
        conn.apply(d)
    assert len(conn.upserts) == 1  # pending stays one entry per track
    with pytest.raises(WebSocketException) as closed:
        await conn.flush()
    assert closed.value.code == 1013


async def test_two_app_instances_both_receive_deltas(
    settings: dict[str, Any], pg_url: str, r: Redis
) -> None:
    async with serve(settings) as (c1, url1), serve(settings) as (c2, url2):
        cookie1, cookie2 = await viewer(c1, pg_url), await viewer(c2, pg_url)
        async with ws(url1, cookie1) as s1, ws(url2, cookie2) as s2:
            await subscribe(s1)
            await subscribe(s2)
            await publish(r, [upsert("vessel:both", 10, 100)])
            for sock in (s1, s2):
                assert ids((await recv(sock))["upserts"]) == {"vessel:both"}


async def test_rest_tracks_bbox_and_detail(
    app_url: tuple[LifespanClient, str], pg_url: str, r: Redis
) -> None:
    c, _ = app_url
    await put_track(r, "vessel:inside", 10.0, 100.0)
    await put_track(r, "helicopter:h1", 11.0, 101.0)
    await put_track(r, "vessel:outside", 20.0, 100.0)
    await r.lpush(
        "trail:vessel:inside",
        "1700000000000,9.90000,99.90000",
        "bad",
        "1700000010000,10.00000,100.00000",
    )
    assert (await c.get(TRACKS, params={"bbox": "99,6,104,14"})).status_code == 401
    await viewer(c, pg_url)
    body = (await c.get(TRACKS, params={"bbox": "99,6,104,14"})).json()
    assert ids(body["tracks"]) == {"vessel:inside", "helicopter:h1"} and not body["truncated"]
    body = (await c.get(TRACKS, params={"bbox": "99,6,104,14", "domain": "helicopter"})).json()
    assert ids(body["tracks"]) == {"helicopter:h1"}
    for bad in ["", "1,2,3", "100,6,99,14", "0,0,90,10", "a,b,c,d", "nan,6,104,14", "0,-89,10,-80"]:
        r422 = await c.get(TRACKS, params={"bbox": bad})
        assert r422.status_code == 422, bad
    assert (await c.get(TRACKS)).status_code == 422
    detail = (await c.get(f"{TRACKS}/vessel:inside")).json()
    assert detail["id"] == "vessel:inside"
    assert detail["trail"] == [
        {"ts": 1700000010000, "lat": 10.0, "lon": 100.0},
        {"ts": 1700000000000, "lat": 9.9, "lon": 99.9},
    ]
    assert (await c.get(f"{TRACKS}/vessel:missing")).status_code == 404
    for bad_id in ["ship:x", "vessel:UPPER", "vessel:" + "a" * 65, "vessel:a b"]:
        assert (await c.get(f"{TRACKS}/{bad_id}")).status_code in (404, 422), bad_id
    assert (await c.get(f"{TRACKS}/ship:x")).status_code == 422


def test_parse_track_tolerates_lua_numbers_and_partial_hashes() -> None:
    base = {"id": "vessel:a", "domain": "vessel", "identifier": "a", "lat": "10", "lon": "-0"}
    t = tracks.parse_track({**base, "ts": "1.7334e+12", "speed_kts": "", "stale": "1"})
    assert t is not None and (t.ts, t.lon, t.speed_kts, t.stale) == (1733400000000, 0, None, True)
    assert tracks.parse_track({**base, "ts": "nan"}) is None
    assert tracks.parse_track({**base, "ts": "1", "lat": "inf"}) is None
    assert tracks.parse_track({**base, "ts": "inf"}) is None  # int(inf): OverflowError
    assert tracks.parse_track({**base, "ts": "-1e999"}) is None
    d = tracks.parse_delta(
        json.dumps({"upserts": [{**base, "ts": "inf"}], "stale": [], "removed": []})
    )
    assert d is not None and d.upserts == []
    assert tracks.parse_track({**base}) is None  # no ts
    assert tracks.parse_track(dict.fromkeys(tracks.FIELDS)) is None  # HMGET of a missing key
    assert tracks.parse_delta("{") is None
    assert tracks.parse_delta(json.dumps({"upserts": 1})) is None


async def test_perf_smoke_clients_x_2k_tracks(
    settings: dict[str, Any], pg_url: str, r: Redis
) -> None:
    """Loose CI check of NFR-3 (p95 < 2 s publish -> client); the 100-client harness is T-405."""
    n_clients, n_tracks, seconds = 50, 2000, 4
    async with serve({**settings, "ws_max_sockets_per_session": n_clients}) as (c, url):
        await perf_smoke(c, url, pg_url, r, n_clients, n_tracks, seconds)


async def perf_smoke(
    c: LifespanClient, url: str, pg_url: str, r: Redis, n_clients: int, n_tracks: int, seconds: int
) -> None:
    cookie = await viewer(c, pg_url)
    socks = [await ws(url, cookie).__aenter__() for _ in range(n_clients)]
    try:
        for sock in socks:
            await subscribe(sock, [95.0, 0.0, 110.0, 20.0])
        latencies: list[float] = []

        async def reader(sock: ClientConnection) -> None:
            while True:
                message = await recv(sock, seconds + 3)
                received = now_ms()
                latencies.append(received - min(u["ts"] for u in message["upserts"]))

        readers = [asyncio.create_task(reader(s)) for s in socks]
        for _ in range(seconds):
            ts = now_ms()
            batch = [
                upsert(f"vessel:{i}", 5 + (i % 100) / 10, 97 + i / 200, ts) for i in range(n_tracks)
            ]
            for i in range(0, n_tracks, 500):
                await publish(r, batch[i : i + 500])
            await asyncio.sleep(1)
        await asyncio.sleep(1.5)
        for task in readers:
            task.cancel()
        p95 = statistics.quantiles(latencies, n=20)[-1]
        print(
            f"perf smoke: {n_clients} clients x {n_tracks} tracks, "
            f"{len(latencies)} deltas, p95 {p95:.0f} ms"
        )
        assert len(latencies) >= n_clients * (seconds - 1)
        assert p95 < 2000
    finally:
        for sock in socks:
            await sock.close()


class Collect:
    """Stand-in for a Conn: records resync requests from the Hub."""

    def __init__(self) -> None:
        self.resync = False
        self.session_id = ""

    def apply(self, d: tracks.Delta) -> None:
        pass


async def test_hub_resyncs_after_pubsub_connection_drop(redis_url: str, r: Redis) -> None:
    hub = tracks.Hub(redis_url)
    conn = Collect()
    hub.conns.add(conn)  # type: ignore[arg-type]
    task = asyncio.create_task(hub.run())

    async def subscribed() -> None:
        while (await r.pubsub_numsub("tracks.delta"))[0][1] < 1:
            await asyncio.sleep(0.05)

    try:
        await asyncio.wait_for(subscribed(), 5)
        conn.resync = False
        assert await r.client_kill_filter(_type="pubsub") >= 1
        async with asyncio.timeout(5):
            while not conn.resync:  # a silent reconnect would never set it
                await asyncio.sleep(0.05)
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await hub.aclose()


async def test_ws_revalidation_does_not_refresh_idle_timer(
    app_url: tuple[LifespanClient, str], pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tracks, "REVALIDATE_S", 0.1)
    c, url = app_url
    start = auth.now()
    async with ws(url, await viewer(c, pg_url)) as sock:
        await subscribe(sock)
        monkeypatch.setattr(auth, "now", lambda: start + 20 * 60)
        await asyncio.sleep(0.4)  # revalidated a few times, 20 min "later": still open
        await sock.send(json.dumps({"type": "ping"}))
        assert await recv(sock) == {"type": "pong"}
        monkeypatch.setattr(auth, "now", lambda: start + 31 * 60)  # idle since login
        with pytest.raises(ConnectionClosed) as closed:
            while True:
                await recv(sock)
        assert closed.value.rcvd is not None and closed.value.rcvd.code == 4401


async def test_sockets_per_session_capped(settings: dict[str, Any], pg_url: str) -> None:
    async with serve({**settings, "ws_max_sockets_per_session": 2}) as (c, url):
        cookie = await viewer(c, pg_url)
        async with ws(url, cookie) as s1, ws(url, cookie) as s2:
            with pytest.raises(InvalidStatus) as refused:
                async with ws(url, cookie):
                    pass
            assert refused.value.response.status_code == 403
            c.cookies.clear()  # else login rotates (deletes) the first session
            other = await viewer(c, pg_url)  # another session is not affected
            async with ws(url, other) as s3:
                await subscribe(s3)
            await subscribe(s1)
            await subscribe(s2)
        hub = c.app.state.hub
        async with asyncio.timeout(3):  # the server drops closed sockets right after the close
            while hub.conns:
                await asyncio.sleep(0.05)
        async with ws(url, cookie) as s4:  # closed sockets free their slots
            await subscribe(s4)


def alert_message(**over: Any) -> dict[str, Any]:
    return {
        "id": str(uuid.uuid4()), "geofence_id": str(uuid.uuid4()), "geofence_name": "Gulf block",
        "asset_id": None, "track_id": "vessel:567000001", "rule_type": "entry_exit",
        "severity": "warning", "reason": "Entered zone (PSV)", "lat": 10.5, "lon": 101.5,
        "opened_at": "2026-12-05T00:00:00Z", "status": "open", **over,
    }  # fmt: skip


async def test_alerts_forwarded_only_to_alert_viewers(
    app_url: tuple[LifespanClient, str], pg_url: str, r: Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(rbac.ROLE_PERMISSIONS, "gis_admin", frozenset({rbac.Permission.MAP_VIEW}))
    c, url = app_url
    seer = await viewer(c, pg_url)
    c.cookies.clear()
    blind = await viewer(c, pg_url, "gis_admin")
    async with ws(url, seer) as s1, ws(url, blind) as s2:
        await subscribe(s1)
        await subscribe(s2)
        good = alert_message()
        await r.publish("alerts.new", json.dumps(alert_message(lat="x")))  # dropped
        await r.publish("alerts.new", "{")
        await r.publish("alerts.new", json.dumps(good))
        got = await recv(s1)
        assert got["type"] == "alert.new" and got["alert"]["id"] == good["id"]
        assert got["alert"]["track_id"] == "vessel:567000001"
        acked = alert_message(id=good["id"], status="acknowledged", ack_at="2026-12-05T00:01:00Z")
        await r.publish("alerts.updated", json.dumps(acked))
        got = await recv(s1)
        assert got["type"] == "alert.updated" and got["alert"]["status"] == "acknowledged"
        with pytest.raises(TimeoutError):
            await recv(s2, 1.5)
