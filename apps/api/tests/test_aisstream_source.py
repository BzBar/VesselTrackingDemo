"""aisstream source (DL-04) on profile local (SQLite + fakeredis, no Docker): write-only key,
fixed host, and the test endpoint against a local fake WebSocket server."""

import json
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from api_settings import make_settings
from test_auth import client
from vtc_api import sources
from vtc_api.app import create_app
from vtc_api.net.safe_fetch import EgressSettings
from websockets.asyncio.server import ServerConnection, serve

KEY = "k3y-do-not-leak"
BODY = {"alias": "ais", "adapter_kind": "aisstream", "domain": "vessel", "secret": KEY}
POSITION = {
    "MessageType": "PositionReport",
    "MetaData": {"MMSI": 567123456, "ShipName": "SEA PEARL"},
    "Message": {"PositionReport": {
        "UserID": 567123456, "Sog": 12.3, "Cog": 87.0, "TrueHeading": 511, "Latitude": 13.1,
        "Longitude": 100.9, "NavigationalStatus": 0,
    }},
}  # fmt: skip


@asynccontextmanager
async def app_client(tmp_path: Path, port: int | None = None) -> AsyncIterator[Any]:
    settings = make_settings(
        app_profile="local", auth_mode="none", redis_url=f"fakeredis://{uuid.uuid4().hex}",
        database_url=f"sqlite+aiosqlite:///{(tmp_path / 'vtc.db').as_posix()}",
    )  # fmt: skip
    app = create_app(settings)
    if port:
        app.state.egress = EgressSettings(internal_allowlist=[f"127.0.0.1:{port}"])
    async with client(app) as c:
        yield c


@asynccontextmanager
async def fake_aisstream(monkeypatch: pytest.MonkeyPatch, reply: list[Any]) -> AsyncIterator[int]:
    async def handler(ws: ServerConnection) -> None:
        assert json.loads(await ws.recv())["APIKey"] == KEY
        for m in reply:
            await ws.send(json.dumps(m))
        if reply:
            await ws.close()
        else:  # stay silent, like a quiet box
            await ws.wait_closed()

    async with serve(handler, "127.0.0.1", 0) as server:
        port = server.sockets[0].getsockname()[1]
        monkeypatch.setattr(sources, "AISSTREAM_URL", f"ws://127.0.0.1:{port}/v0/stream")
        yield port


async def test_key_is_write_only_and_the_host_is_fixed(tmp_path: Path) -> None:
    async with app_client(tmp_path) as c:
        made = await c.post("/api/v1/sources", json=BODY)
        assert made.status_code == 201 and made.json()["has_secret"] is True
        listed = await c.get("/api/v1/sources")
        assert KEY not in made.text + listed.text
        assert (
            await c.post(
                "/api/v1/sources", json=BODY | {"alias": "b", "endpoint_url": "https://x.example"}
            )
        ).status_code == 422
        assert (
            await c.post("/api/v1/sources", json=BODY | {"alias": "c", "config": {"bbox": [1, 2]}})
        ).status_code == 422
        ok = await c.post(
            "/api/v1/sources", json=BODY | {"alias": "d", "config": {"bbox": [5, 95, 21, 106]}}
        )
        assert ok.status_code == 201


async def test_test_button_returns_a_sample_without_the_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with fake_aisstream(monkeypatch, [POSITION]) as port, app_client(tmp_path, port) as c:
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        r = await c.post(f"/api/v1/sources/{sid}/test")
    assert r.status_code == 200 and KEY not in r.text
    body = r.json()
    assert (body["adapterType"], body["count"]) == ("aisstream", 1)
    assert body["sample"][0]["identifier"] == "567123456" and body["warning"] is None


async def test_bad_key_shows_a_fixed_error_code(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    reply = [{"error": "Api Key Is Not Valid"}]
    async with fake_aisstream(monkeypatch, reply) as port, app_client(tmp_path, port) as c:
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        r = await c.post(f"/api/v1/sources/{sid}/test")
    assert r.status_code == 502 and "rejected" in r.text and KEY not in r.text


async def test_host_outside_the_allowlist_is_refused(tmp_path: Path) -> None:
    async with app_client(tmp_path, 1) as c:  # default URL: stream.aisstream.io is not allowed
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        r = await c.post(f"/api/v1/sources/{sid}/test")
    assert r.status_code == 422 and "host_not_allowed" in r.text


async def test_silence_is_reported_as_an_unverified_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(sources, "STREAM_TEST_S", 0.3)
    async with fake_aisstream(monkeypatch, []) as port, app_client(tmp_path, port) as c:
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        r = await c.post(f"/api/v1/sources/{sid}/test")
    assert r.status_code == 200 and r.json()["count"] == 0
    assert "key is not verified" in r.json()["warning"]
