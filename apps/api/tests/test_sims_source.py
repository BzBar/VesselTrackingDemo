"""SIMS source + OAuth (DL-05) on profile local (SQLite + fakeredis, no Docker) against a fake IdP
and a fake SIMS API behind the real safe_fetch: browser flow (PKCE, state), client credentials,
refresh-token rotation, the Test button, and that no secret ever leaves."""

import base64
import functools
import hashlib
import json
import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, parse_qsl, urlsplit

import httpx
import pytest
from api_settings import make_settings
from cryptography.fernet import Fernet
from test_auth import client
from vtc_api import sources
from vtc_api.app import create_app
from vtc_api.net.oauth import AccessTokens, OAuthError, SimsConfig, pkce_pair
from vtc_api.net.safe_fetch import EgressSettings, safe_fetch

IDP, API = "http://127.0.0.1:9001", "http://127.0.0.1:9002"
ROW = {
    "VESSEL_NAME": "SINGH DEIY 2", "SIMS_VESSEL_TYPE": 74, "AIS_ID": 242424242,
    "RECORD_TIME": "2026-12-09T18:49:28-06:00", "LATITUDE": 12.569992, "LONGITUDE": 100.909582,
    "SOG": 6.5, "COG": 241.9, "HEADING": 0, "ORIENT": 242, "isOldData": False,
}  # fmt: skip
BROWSER = {
    "auth_mode": "oauth2_browser", "client_id": "cid", "scope": "api offline_access",
    "authorize_url": f"{IDP}/authorize", "token_url": f"{IDP}/token",
}  # fmt: skip
BODY = {
    "alias": "sims", "adapter_kind": "sims_json", "domain": "vessel", "endpoint_url": f"{API}/v",
    "config": BROWSER,
}  # fmt: skip
SECRETS = ("auth-code-1", "refresh-1", "refresh-2", "access-1", "client-s3cret")


def reply(status: int, body: Any = None) -> httpx.Response:
    return httpx.Response(status, stream=httpx.ByteStream(json.dumps(body).encode()))


class World:
    """Fake IdP (/.well-known, /token) and SIMS (/v)."""

    def __init__(self) -> None:
        self.challenge = ""
        self.valid_refresh = {"refresh-1"}
        self.minted = 0
        self.forms: list[dict[str, str]] = []
        self.sims_auth: list[str | None] = []
        self.rows: Any = [ROW]

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/.well-known/openid-configuration":
            return reply(200, {
                "authorization_endpoint": f"{IDP}/authorize", "token_endpoint": f"{IDP}/token",
            })  # fmt: skip
        if path == "/token":
            form = dict(parse_qsl(request.content.decode()))
            self.forms.append(form)
            grant = form["grant_type"]
            if grant == "authorization_code":
                verifier = form.get("code_verifier", "")
                digest = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
                if form["code"] != "auth-code-1" or digest.rstrip(b"=").decode() != self.challenge:
                    return reply(400, {"error": "invalid_grant"})
                return reply(
                    200,
                    {"access_token": "access-1", "expires_in": 3600, "refresh_token": "refresh-1"},
                )
            if grant == "client_credentials":
                if form.get("client_secret") != "client-s3cret":
                    return reply(401, {"error": "invalid_client"})
                return reply(200, {"access_token": "access-1", "expires_in": 3600})
            if form["refresh_token"] not in self.valid_refresh:
                return reply(400, {"error": "invalid_grant"})
            self.valid_refresh.discard(form["refresh_token"])
            self.minted += 1
            self.valid_refresh.add(f"refresh-{self.minted + 1}")
            return reply(200, {
                "access_token": "access-1", "expires_in": 3600,
                "refresh_token": f"refresh-{self.minted + 1}",
            })  # fmt: skip
        self.sims_auth.append(request.headers.get("authorization"))
        return reply(200, self.rows)


@asynccontextmanager
async def app_client(tmp_path: Path, world: World) -> AsyncIterator[Any]:
    settings = make_settings(
        app_profile="local", auth_mode="none", redis_url=f"fakeredis://{uuid.uuid4().hex}",
        database_url=f"sqlite+aiosqlite:///{(tmp_path / 'vtc.db').as_posix()}",
    )  # fmt: skip
    app = create_app(settings)
    egress = EgressSettings(internal_allowlist=["127.0.0.1:9001", "127.0.0.1:9002"])
    app.state.egress = egress
    app.state.fetch = functools.partial(
        safe_fetch, settings=egress, transport=httpx.MockTransport(world)
    )
    async with client(app) as c:
        yield c


async def connected(c: Any, sid: str) -> bool:
    items = (await c.get("/api/v1/sources")).json()["items"]
    return next(i for i in items if i["id"] == sid)["oauth_connected"]  # type: ignore[no-any-return]


async def connect(c: Any, world: World, sid: str) -> httpx.Response:
    """The browser flow, with the fake IdP remembering the PKCE challenge it was sent."""
    start = await c.get(f"/api/v1/sources/{sid}/oauth/start")
    assert start.status_code == 302
    query = parse_qs(urlsplit(start.headers["location"]).query)
    world.challenge = query["code_challenge"][0]
    done: httpx.Response = await c.get(
        "/api/v1/sources/oauth/callback",
        params={"state": query["state"][0], "code": "auth-code-1"},
    )
    return done


async def test_config_is_validated_and_never_holds_secrets(tmp_path: Path) -> None:
    async with app_client(tmp_path, World()) as c:
        cases: list[tuple[dict[str, Any], str]] = [
            ({"endpoint_url": None}, "endpoint_url"),
            ({"config": BROWSER | {"time_mode": "local"}}, "time_mode"),
            ({"config": BROWSER | {"client_secret": "client-s3cret"}}, "client_secret"),
            ({"config": {**BROWSER, "client_id": None}}, "client_id"),
            ({"config": {"auth_mode": "oauth2_client_credentials", "client_id": "x"}}, "token_url"),
            (
                {
                    "endpoint_url": "http://sims.example/v",
                    "config": BROWSER
                    | {
                        "token_url": "https://idp.example/t",
                        "authorize_url": "https://idp.example/a",
                    },
                },
                "https",
            ),
            ({"poll_interval_s": 0}, "poll_interval_s"),
        ]
        for patch, needle in cases:
            r = await c.post("/api/v1/sources", json=BODY | patch)
            assert r.status_code == 422 and needle in r.text, (patch, r.text)
            assert "client-s3cret" not in r.text
        ok = await c.post(
            "/api/v1/sources", json=BODY | {"poll_interval_s": 1, "secret": "client-s3cret"}
        )
        assert ok.status_code == 201
        assert ok.json()["has_secret"] is True and ok.json()["oauth_connected"] is False
        assert "client-s3cret" not in ok.text


async def test_browser_flow_connects_and_test_shows_bangkok_ready_utc_times(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO)
    world = World()
    async with app_client(tmp_path, world) as c:
        made = (await c.post("/api/v1/sources", json=BODY | {"secret": "client-s3cret"})).json()
        sid = made["id"]
        not_yet = await c.post(f"/api/v1/sources/{sid}/test")
        assert not_yet.status_code == 409 and "not_connected" in not_yet.text
        done = await connect(c, world, sid)
        assert done.status_code == 302 and done.headers["location"] == "/?oauth=connected"
        start_form = world.forms[0]
        assert start_form["redirect_uri"] == "https://vtc.test/api/v1/sources/oauth/callback"
        assert start_form["client_secret"] == "client-s3cret" and start_form["client_id"] == "cid"
        listed = await c.get("/api/v1/sources")
        assert await connected(c, sid) is True
        test = await c.post(f"/api/v1/sources/{sid}/test")
        assert test.status_code == 200
        body = test.json()
        assert (body["count"], body["warning"]) == (1, None)
        assert body["sample"][0]["ts"].startswith("2026-12-09T18:49:28")  # offset ignored
        assert world.sims_auth == ["Bearer access-1"]
        assert world.forms[1]["grant_type"] == "refresh_token"  # rotated: refresh-1 -> refresh-2
        stored = await sources.DbRefreshStore(c.app.state.db, uuid.UUID(sid)).load()
        key = c.app.state.settings.secrets_key.get_secret_value()
        assert stored and Fernet(key).decrypt(stored) == b"refresh-2"
        everything = done.text + listed.text + test.text + str(dict(done.headers))
        everything += "\n".join(
            r.getMessage() for r in caplog.records if r.name != "httpx"
        )  # the test client's own
        assert not [s for s in SECRETS if s in everything]


async def test_the_authorize_redirect_carries_pkce_state_and_the_apps_own_callback(
    tmp_path: Path,
) -> None:
    async with app_client(tmp_path, World()) as c:
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        r = await c.get(f"/api/v1/sources/{sid}/oauth/start")
    loc = urlsplit(r.headers["location"])
    q = {k: v[0] for k, v in parse_qs(loc.query).items()}
    assert f"{loc.scheme}://{loc.netloc}{loc.path}" == f"{IDP}/authorize"
    assert (
        q["response_type"] == "code"
        and q["client_id"] == "cid"
        and q["scope"] == "api offline_access"
    )
    assert q["code_challenge_method"] == "S256" and len(q["code_challenge"]) == 43
    assert q["redirect_uri"] == "https://vtc.test/api/v1/sources/oauth/callback"
    assert "code_verifier" not in q and len(q["state"]) >= 32


async def test_oidc_discovery_replaces_explicit_urls(tmp_path: Path) -> None:
    config = {
        "auth_mode": "oauth2_browser",
        "client_id": "cid",
        "oidc_discovery_url": f"{IDP}/.well-known/openid-configuration",
    }
    world = World()
    async with app_client(tmp_path, world) as c:
        sid = (await c.post("/api/v1/sources", json=BODY | {"config": config})).json()["id"]
        assert (await connect(c, world, sid)).status_code == 302


async def test_state_carries_its_source_and_replay_unknown_and_expiry_are_rejected(
    tmp_path: Path,
) -> None:
    world = World()
    cb = "/api/v1/sources/oauth/callback"
    async with app_client(tmp_path, world) as c:
        a = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        b = (await c.post("/api/v1/sources", json=BODY | {"alias": "other"})).json()["id"]
        start = await c.get(f"/api/v1/sources/{a}/oauth/start")
        query = parse_qs(urlsplit(start.headers["location"]).query)
        world.challenge = query["code_challenge"][0]
        params = {"state": query["state"][0], "code": "auth-code-1"}
        for bad in ({"code": "auth-code-1"}, {"state": "nope", "code": "auth-code-1"}):
            assert (await c.get(cb, params=bad)).status_code == 400  # none / unknown state
        stale = {"source": a, "verifier": "v", "exp": 1.0}
        await c.app.state.redis.set(sources.OAUTH_STATE + "old", json.dumps(stale))
        assert (await c.get(cb, params={"state": "old", "code": "x"})).status_code == 400
        assert world.forms == []  # nothing was ever sent to the token endpoint
        assert (await c.get(cb, params=params)).status_code == 302  # state of a connects a ...
        assert await connected(c, a) is True and await connected(c, b) is False  # ... only a
        assert (await c.get(cb, params=params)).status_code == 400  # replay


async def test_a_wrong_code_does_not_connect(tmp_path: Path) -> None:
    world = World()
    async with app_client(tmp_path, world) as c:
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        start = await c.get(f"/api/v1/sources/{sid}/oauth/start")
        query = parse_qs(urlsplit(start.headers["location"]).query)
        world.challenge = "different-challenge"  # PKCE verifier no longer matches
        r = await c.get(
            "/api/v1/sources/oauth/callback",
            params={"state": query["state"][0], "code": "auth-code-1"},
        )
        assert r.status_code == 409 and "token_rejected" in r.text
        assert await connected(c, sid) is False
        denied = await c.get(f"/api/v1/sources/{sid}/oauth/start")
        state = parse_qs(urlsplit(denied.headers["location"]).query)["state"][0]
        r = await c.get(
            "/api/v1/sources/oauth/callback",
            params={"state": state, "error": "access_denied"},
        )
        assert r.headers["location"] == "/?oauth=denied"


async def test_idp_host_outside_the_allowlist_is_refused(tmp_path: Path) -> None:
    config = {
        "auth_mode": "oauth2_browser",
        "client_id": "cid",
        "oidc_discovery_url": "https://idp.example/.well-known/openid-configuration",
    }
    async with app_client(tmp_path, World()) as c:
        sid = (await c.post("/api/v1/sources", json=BODY | {"config": config})).json()["id"]
        r = await c.get(f"/api/v1/sources/{sid}/oauth/start")
    assert r.status_code == 422 and "host_not_allowed" in r.text


async def test_client_credentials_source_tests_without_a_browser(tmp_path: Path) -> None:
    config = {
        "auth_mode": "oauth2_client_credentials",
        "client_id": "cid",
        "token_url": f"{IDP}/token",
        "time_mode": "wallclock_tz:Asia/Bangkok",
    }
    world = World()
    world.rows = [ROW, {**ROW, "LATITUDE": 99}]
    async with app_client(tmp_path, world) as c:
        sid = (
            await c.post(
                "/api/v1/sources", json=BODY | {"config": config, "secret": "client-s3cret"}
            )
        ).json()["id"]
        r = await c.post(f"/api/v1/sources/{sid}/test")
    body = r.json()
    assert r.status_code == 200 and body["count"] == 1 and "1 row(s) dropped" in body["warning"]
    assert body["sample"][0]["ts"].startswith("2026-12-09T11:49:28")  # Bangkok wall clock -> UTC
    assert world.sims_auth == ["Bearer access-1"] and "client-s3cret" not in r.text


async def test_changing_the_idp_forgets_the_refresh_token(tmp_path: Path) -> None:
    world = World()
    async with app_client(tmp_path, world) as c:
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        await connect(c, world, sid)
        same = await c.put(
            f"/api/v1/sources/{sid}", json=BODY | {"config": BROWSER | {"scope": "x"}}
        )
        assert same.json()["oauth_connected"] is True  # scope only: still connected
        moved = await c.put(
            f"/api/v1/sources/{sid}", json=BODY | {"config": BROWSER | {"client_id": "other"}}
        )
        assert moved.json()["oauth_connected"] is False


async def test_a_dead_refresh_token_is_a_reconnect_error_with_a_fixed_code(tmp_path: Path) -> None:
    world = World()
    async with app_client(tmp_path, world) as c:
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        await connect(c, world, sid)
        world.valid_refresh = set()
        r = await c.post(f"/api/v1/sources/{sid}/test")
    assert r.status_code == 409 and "token_rejected" in r.text and "refresh-" not in r.text


class Clock:
    t = 0.0

    def __call__(self) -> float:
        return self.t


class Store:
    def __init__(self, key: str) -> None:
        self.fernet = Fernet(key)
        self.value: bytes = self.fernet.encrypt(b"refresh-1")

    async def load(self) -> bytes | None:
        return self.value

    async def save(self, token_enc: bytes) -> None:
        self.value = token_enc


async def test_access_token_is_cached_until_shortly_before_expiry_then_refreshed() -> None:
    world, clock, key = World(), Clock(), Fernet.generate_key().decode()
    store = Store(key)
    egress = EgressSettings(internal_allowlist=["127.0.0.1:9001"])
    fetch = functools.partial(safe_fetch, settings=egress, transport=httpx.MockTransport(world))
    cfg = SimsConfig.model_validate(BROWSER)
    tokens = AccessTokens(
        cfg, fetch, secrets_key=key, client_secret_enc=None, store=store, clock=clock
    )
    assert await tokens.bearer() == "access-1" and await tokens.bearer() == "access-1"
    assert len(world.forms) == 1  # cached
    clock.t = 3600 - 61
    await tokens.bearer()
    assert len(world.forms) == 1
    clock.t = 3600 - 59  # inside the 60 s margin
    await tokens.bearer()
    assert len(world.forms) == 2 and store.fernet.decrypt(store.value) == b"refresh-3"
    world.valid_refresh = set()
    clock.t = 9999
    with pytest.raises(OAuthError) as err:
        await tokens.bearer()
    assert str(err.value) == "token_rejected" and err.value.reconnect is True


def test_pkce_pair_is_s256() -> None:
    verifier, challenge = pkce_pair()
    expected = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=")
    assert challenge == expected.decode() and 43 <= len(verifier) <= 128
