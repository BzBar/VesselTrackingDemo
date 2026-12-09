"""Data sources CRUD (T-109) and source test (SPEC §5.7, §6.2; T-108), the test ported from
legacy/server.ts `/api/feeds/test`. All routes need data_sources:manage (System Admin), which also
covers writing endpoint_url (the URL the worker and the test call through safe_fetch).

Secrets are write-only: `secret` is accepted on create/replace, stored Fernet-encrypted
(SECRETS_KEY) and answered only as `has_secret`. On replace, omitting `secret` keeps it and
`null` clears it. Secret-looking keys in `config` or the URL query are refused, so a credential
cannot end up in responses, audit rows or logs by another route.

Gap G5: the browser sends only the source id. The stored credential (`secret_enc`, Fernet with
SECRETS_KEY) is decrypted here, sent upstream as a Bearer token via safe_fetch, and never returned,
logged or audited. The reply is a count and a few normalised tracks, never the raw upstream body.
Legacy MetOcean/radar detection is not ported: those payloads normalise to zero tracks.
"""

import asyncio
import json
import re
import secrets
import time
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, Self, cast
from urllib.parse import parse_qsl

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, Request
from fastapi.responses import RedirectResponse
from pydantic import (
    BaseModel,
    Field,
    SecretStr,
    ValidationError,
    field_validator,
    model_validator,
)
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker
from starlette.exceptions import HTTPException
from vtc_domain import normalizers
from vtc_domain.aisstream import normalize_aisstream
from vtc_domain.base_stations import normalize_base_stations
from vtc_domain.models import AssetDomain, NormalizedTrack
from vtc_domain.sims import normalize_sims

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import Limit, Offset, Page, checked_url, https_or_internal, paged, publish
from vtc_api.db.models import DataSource
from vtc_api.net.aisstream import (
    DEFAULT_BBOX,
    AisStreamError,
    messages,
    open_key,
    valid_bbox,
)
from vtc_api.net.aisstream import (
    URL as AISSTREAM_URL,
)
from vtc_api.net.oauth import (
    AccessTokens,
    OAuthError,
    SimsConfig,
    authorize_redirect,
    endpoints,
    exchange_code,
    open_secret,
    pkce_pair,
)
from vtc_api.net.safe_fetch import SafeFetchError
from vtc_api.net.upstream import REFUSED, UpstreamError, fetch_json
from vtc_api.rbac import Permission, require
from vtc_api.settings import Settings

router = APIRouter(prefix="/sources", tags=["sources"])
SysAdmin = Annotated[CurrentUser, Depends(require(Permission.DATA_SOURCES_MANAGE))]

OPENSKY_DEFAULT = (  # legacy default: Thailand FIR box
    "https://opensky-network.org/api/states/all?lamin=5.5&lomin=96.5&lamax=20.5&lomax=106.0"
)
TIMEOUT_S = 8.0
MAX_BYTES = 5 * 1024 * 1024
SAMPLE = 3
MAX_CONFIG_BYTES = 16 * 1024
# Broader than audit.SECRET_KEY: also header names such as Authorization, X-Api-Key, Cookie.
CREDENTIAL = re.compile(r"auth|api[-_]?key|password|secret|token|credential|cookie", re.I)
# Provider minimum poll intervals (s), also enforced by vtc_worker.free_feeds (docs cited there).
POLL_FLOOR_S = {"opensky": 10, "adsb_v2": 5, "sims_json": 1, "base_station_health": 10}
SIMS_KINDS = ("sims_json", "base_station_health")  # same poller, login and config
AdapterKind = Literal[  # db.models.ADAPTER_KINDS
    "commercial_ais", "commercial_adsb", "ais_nmea", "adsb_sbs",
    "opensky", "adsb_v2", "simulator", "custom_json", "aisstream", "sims_json",
    "base_station_health",
]  # fmt: skip


def secret_keys(value: object) -> bool:
    """True if any dict key at any depth looks like a credential."""
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            if any(CREDENTIAL.search(str(k)) for k in item):
                return True
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
    return False


class SourceIn(BaseModel):
    alias: str = Field(min_length=1, max_length=100)
    adapter_kind: AdapterKind
    domain: AssetDomain
    endpoint_url: str | None = Field(default=None, max_length=2048)
    config: dict[str, Any] = Field(default_factory=dict)
    secret: SecretStr | None = Field(default=None, min_length=1, max_length=4096)
    enabled: bool = False
    priority: int = Field(default=0, ge=0, le=1000)
    poll_interval_s: int | None = Field(default=None, ge=1, le=86_400)

    @field_validator("config")
    @classmethod
    def no_secrets_in_config(cls, v: dict[str, Any]) -> dict[str, Any]:
        if len(json.dumps(v)) > MAX_CONFIG_BYTES:
            raise ValueError(f"must be at most {MAX_CONFIG_BYTES} bytes as JSON")
        return v

    @model_validator(mode="after")
    def config_rules(self) -> Self:
        if self.adapter_kind in SIMS_KINDS:  # fixed keys (auth_mode, token_url, ...), no secrets
            if not self.endpoint_url:
                raise ValueError(f"{self.adapter_kind} needs endpoint_url")
            try:
                SimsConfig.model_validate(self.config)
            except ValidationError as exc:  # loc + msg only: never the input values
                raise ValueError(
                    "config: "
                    + "; ".join(f"{'.'.join(map(str, e['loc']))} {e['msg']}" for e in exc.errors())
                ) from None
        elif secret_keys(self.config):
            raise ValueError("config must not hold credentials: send them in `secret`")
        return self

    @model_validator(mode="after")
    def aisstream_fixed_host(self) -> Self:
        if self.adapter_kind == "aisstream" and self.endpoint_url:
            raise ValueError("aisstream always uses its own host: endpoint_url must be empty")
        if self.adapter_kind == "aisstream":
            valid_bbox(self.config)
        return self

    @model_validator(mode="after")
    def provider_floor(self) -> Self:
        floor = POLL_FLOOR_S.get(self.adapter_kind)
        if floor and self.poll_interval_s is not None and self.poll_interval_s < floor:
            raise ValueError(f"poll_interval_s must be >= {floor} s for {self.adapter_kind}")
        return self


class Attribution(BaseModel):
    text: str
    url: str


# Free public feeds (T-203) must credit the provider wherever their data is shown.
ATTRIBUTION = {
    "opensky": Attribution(text="The OpenSky Network", url="https://opensky-network.org"),
    "adsb_v2": Attribution(text="ADSB.lol (ODbL 1.0)", url="https://adsb.lol"),
}


class SourceOut(BaseModel):
    id: uuid.UUID
    alias: str
    adapter_kind: str
    domain: str
    endpoint_url: str | None
    config: dict[str, Any]
    has_secret: bool
    oauth_connected: bool  # a refresh token is stored (sims_json + oauth2_browser)
    enabled: bool
    priority: int
    poll_interval_s: int | None
    last_ok_at: datetime | None
    last_error: str | None
    attribution: Attribution | None


def out(row: DataSource) -> SourceOut:
    derived = {
        "has_secret": row.secret_enc is not None,
        "oauth_connected": row.oauth_refresh_enc is not None,
        "attribution": ATTRIBUTION.get(row.adapter_kind),
    }
    fields = {f: getattr(row, f) for f in SourceOut.model_fields if f not in derived}
    return SourceOut.model_validate({**fields, **derived})


def snapshot(source: SourceOut) -> dict[str, Any]:
    return source.model_dump(mode="json")


def check_endpoint(url: str | None, has_secret: bool) -> None:
    if url is None:
        return
    parsed = checked_url(url, "endpoint_url")
    if any(CREDENTIAL.search(k) for k, _ in parse_qsl(parsed.query, keep_blank_values=True)):
        raise HTTPException(422, "endpoint_url: credentials go in `secret`, not the URL")
    if has_secret and parsed.scheme != "https":
        raise HTTPException(422, "endpoint_url: a source with a secret needs https")


IDP_KEYS = ("auth_mode", "token_url", "oidc_discovery_url", "client_id")


def idp(config: dict[str, Any]) -> tuple[Any, ...]:
    return tuple(config.get(k) for k in IDP_KEYS)


def check_sims(body: SourceIn, request: Request) -> None:
    """Every SIMS and IdP URL: the safe_fetch URL rules, no credentials in a query, and with an
    OAuth login https (an internal-allowlist host:port may stay http: lab and loopback)."""
    cfg = SimsConfig.model_validate(body.config)
    for url in [body.endpoint_url or "", *cfg.urls]:
        check_endpoint(url, False)
        if cfg.auth_mode != "none":
            https_or_internal(url, "url", request.app.state.egress)


async def save(db: Db, request: Request, row: DataSource, body: SourceIn) -> None:
    if "secret" in body.model_fields_set:  # omitted keeps the stored secret, null clears it
        key = request.app.state.settings.secrets_key.get_secret_value()
        secret = body.secret.get_secret_value().encode() if body.secret else None
        row.secret_enc = Fernet(key).encrypt(secret) if secret else None
    if body.adapter_kind in SIMS_KINDS:
        check_sims(body, request)
    else:
        check_endpoint(body.endpoint_url, row.secret_enc is not None)
    if row.oauth_refresh_enc is not None and idp(row.config) != idp(body.config):
        row.oauth_refresh_enc = None  # a refresh token belongs to one IdP and client: reconnect
    for field, value in body.model_dump(exclude={"secret"}).items():
        setattr(row, field, value)
    db.add(row)
    try:
        await db.flush()
    except IntegrityError:
        raise HTTPException(409, "A data source with that alias already exists") from None


async def locked(db: Db, source_id: uuid.UUID) -> DataSource:
    row = await db.get(DataSource, source_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "Data source not found")
    return row


async def commit_change(
    db: Db,
    request: Request,
    row: DataSource,
    action: Literal["created", "updated"],
    before: dict[str, Any] | None = None,
) -> SourceOut:
    result = out(row)
    after = snapshot(result)
    await audit(db, request, f"source_{action}", "data_source", row.id, before=before, after=after)
    await db.commit()
    await publish(request, "data_source", row.id, action)
    return result


@router.get("")
async def list_sources(
    db: Db, _: SysAdmin, limit: Limit = 100, offset: Offset = 0
) -> Page[SourceOut]:
    stmt = select(DataSource).order_by(DataSource.alias)
    total, rows = await paged(db, stmt, limit, offset)
    return Page(items=[out(r[0]) for r in rows], total=total, limit=limit, offset=offset)


# Before /{source_id}: "oauth" is not an id. One fixed redirect URI for every source: the source
# comes from the server-side state, never from the URL.
@router.get("/oauth/callback")
async def oauth_callback(
    request: Request, db: Db, _: SysAdmin,
    state: str = "", code: str = "", error: str | None = None,
) -> RedirectResponse:  # fmt: skip
    """The IdP sends the browser back here. The state is single use, expires and carries the
    source it was issued for; the code is exchanged (PKCE verifier), only the encrypted
    refresh token is kept."""
    raw = await request.app.state.redis.getdel(OAUTH_STATE + state) if state else None
    try:
        held = json.loads(raw) if raw else {}
        source_id = uuid.UUID(held["source"])
        valid = held["exp"] > time.time()
    except (ValueError, AttributeError, KeyError, TypeError):
        valid = False
    if not valid:
        raise HTTPException(400, "OAuth state is invalid, expired or already used: connect again")
    row, cfg = await browser_source(db, source_id)
    if error or not code:
        return RedirectResponse("/?oauth=denied", status_code=302)  # the IdP's text is not echoed
    secret_enc = row.secret_enc
    await db.rollback()
    keys = request.app.state.settings.secrets_key.get_secret_value()
    try:
        token = await exchange_code(
            cfg, request.app.state.fetch, code=code, verifier=held["verifier"],
            redirect_uri=str(request.url_for("oauth_callback")),
            client_secret=open_secret(secret_enc, keys),
        )  # fmt: skip
    except OAuthError as exc:
        raise oauth_failure(exc) from None
    if not token.refresh_token:
        msg = "OAuth: no refresh token issued (add the offline_access scope)"
        raise UpstreamError(502, "no_refresh_token", msg)
    row = await locked(db, source_id)
    row.oauth_refresh_enc = Fernet(keys).encrypt(token.refresh_token.encode())
    row.last_error = None
    await audit(db, request, "source.oauth_connected", "data_source", source_id)
    await db.commit()
    await publish(request, "data_source", source_id, "updated")
    return RedirectResponse("/?oauth=connected", status_code=302)


@router.get("/{source_id}")
async def get_source(source_id: uuid.UUID, db: Db, _: SysAdmin) -> SourceOut:
    row = await db.get(DataSource, source_id)
    if row is None:
        raise HTTPException(404, "Data source not found")
    return out(row)


@router.post("", status_code=201)
async def create_source(body: SourceIn, request: Request, db: Db, _: SysAdmin) -> SourceOut:
    row = DataSource()
    await save(db, request, row, body)
    return await commit_change(db, request, row, "created")


@router.put("/{source_id}")
async def replace_source(
    source_id: uuid.UUID, body: SourceIn, request: Request, db: Db, _: SysAdmin
) -> SourceOut:
    row = await locked(db, source_id)
    before = snapshot(out(row))
    await save(db, request, row, body)
    return await commit_change(db, request, row, "updated", before)


@router.post("/{source_id}/toggle")
async def toggle_source(source_id: uuid.UUID, request: Request, db: Db, _: SysAdmin) -> SourceOut:
    row = await locked(db, source_id)
    before = snapshot(out(row))
    row.enabled = not row.enabled
    await db.flush()
    return await commit_change(db, request, row, "updated", before)


@router.delete("/{source_id}", status_code=204)
async def delete_source(source_id: uuid.UUID, request: Request, db: Db, _: SysAdmin) -> None:
    before = snapshot(out(await locked(db, source_id)))
    await db.execute(delete(DataSource).where(DataSource.id == source_id))
    await audit(db, request, "source_deleted", "data_source", source_id, before=before)
    await db.commit()
    await publish(request, "data_source", source_id, "deleted")


OAUTH_STATE = "vtc:oauth:state:"  # Redis: state -> {source, verifier, exp}; read once (GETDEL)
OAUTH_STATE_TTL_S = 600


class DbRefreshStore:
    """net.oauth.RefreshStore over data_sources.oauth_refresh_enc, one short session per call."""

    def __init__(self, db: async_sessionmaker[Any], source_id: uuid.UUID) -> None:
        self._db, self._id = db, source_id

    async def load(self) -> bytes | None:
        async with self._db() as session:
            token: bytes | None = await session.scalar(
                select(DataSource.oauth_refresh_enc).where(DataSource.id == self._id)
            )
            return token

    async def save(self, token_enc: bytes) -> None:
        async with self._db() as session:
            await session.execute(
                update(DataSource)
                .where(DataSource.id == self._id)
                .values(oauth_refresh_enc=token_enc)
            )
            await session.commit()


def oauth_failure(exc: OAuthError) -> UpstreamError:
    """Fixed code, never a token or an upstream body."""
    code = str(exc)
    if code in {c.value for c in REFUSED}:
        return UpstreamError(422, code, "Upstream URL is not allowed")
    return UpstreamError(409 if exc.reconnect else 502, code, f"OAuth: {code}")


async def browser_source(db: Db, source_id: uuid.UUID) -> tuple[DataSource, SimsConfig]:
    row = await db.get(DataSource, source_id)
    if row is None:
        raise HTTPException(404, "Data source not found")
    cfg = SimsConfig.model_validate(row.config) if row.adapter_kind in SIMS_KINDS else None
    if cfg is None or cfg.auth_mode != "oauth2_browser":
        raise HTTPException(422, "Data source does not use a browser OAuth login")
    return row, cfg


@router.get("/{source_id}/oauth/start")
async def oauth_start(
    source_id: uuid.UUID, request: Request, db: Db, _: SysAdmin
) -> RedirectResponse:
    """Send the browser to the IdP: authorization code + PKCE, state bound to this source."""
    _row, cfg = await browser_source(db, source_id)
    await db.rollback()
    try:
        authorize, _token = await endpoints(cfg, request.app.state.fetch)
    except OAuthError as exc:
        raise oauth_failure(exc) from None
    if not authorize:
        raise UpstreamError(502, "discovery_failed", "OAuth: discovery_failed")
    state, (verifier, challenge) = secrets.token_urlsafe(32), pkce_pair()
    held = {"source": str(source_id), "verifier": verifier, "exp": time.time() + OAUTH_STATE_TTL_S}
    await request.app.state.redis.set(OAUTH_STATE + state, json.dumps(held), ex=OAUTH_STATE_TTL_S)
    target = authorize_redirect(
        authorize, client_id=cfg.client_id or "", scope=cfg.scope, state=state, challenge=challenge,
        redirect_uri=str(request.url_for("oauth_callback")),
    )  # fmt: skip
    return RedirectResponse(target, status_code=302)


class SourceTestResult(BaseModel):
    ok: Literal[True] = True
    adapterType: str
    count: int
    sample: list[NormalizedTrack]
    stations: list[dict[str, Any]] = Field(default_factory=list)  # base_station_health only
    warning: str | None = None


STREAM_TEST_S = 8.0  # listen this long, or until SAMPLE tracks arrived


async def try_aisstream(
    secret_enc: bytes | None, config: dict[str, Any], source_id: str, request: Request
) -> SourceTestResult:
    """Connect briefly with the stored key and return a few normalised vessels. The key stays
    inside this call: errors carry fixed codes only."""
    bbox = config.get("bbox") or DEFAULT_BBOX
    tracks: list[NormalizedTrack] = []
    statics: dict[str, dict[str, Any]] = {}
    try:
        key = open_key(secret_enc, request.app.state.settings.secrets_key.get_secret_value())
        stream = messages(key, bbox, request.app.state.egress, url=AISSTREAM_URL)
        try:
            async with asyncio.timeout(STREAM_TEST_S):
                async for msg in stream:
                    if t := normalize_aisstream(msg, source_id=source_id, statics=statics):
                        tracks.append(t)
                        if len(tracks) >= SAMPLE:
                            break
        except TimeoutError:
            pass  # a quiet box: connected and subscribed, nothing yet
        except AisStreamError as exc:
            if not (tracks and str(exc) == "closed"):  # hung up after delivering: still a sample
                raise
        finally:
            await stream.aclose()
    except SafeFetchError as exc:
        raise UpstreamError(422, exc.code.value, "Upstream URL is not allowed") from None
    except AisStreamError as exc:
        status = 500 if str(exc) in ("secret_unreadable", "no_key") else 502
        raise UpstreamError(status, str(exc), f"aisstream.io: {exc}") from None
    warning = None if tracks else "No messages received: the key is not verified."
    return SourceTestResult(
        adapterType="aisstream", count=len(tracks), sample=tracks, warning=warning
    )


async def try_sims(
    kind: str, source_id: uuid.UUID, url: str | None, config: dict[str, Any],
    secret_enc: bytes | None,
    request: Request,
) -> SourceTestResult:  # fmt: skip
    """One poll with the stored login: a count and a few normalised vessels, never the body."""
    cfg = SimsConfig.model_validate(config)
    app = request.app
    tokens = AccessTokens(
        cfg, app.state.fetch, secrets_key=app.state.settings.secrets_key.get_secret_value(),
        client_secret_enc=secret_enc, store=DbRefreshStore(app.state.db, source_id),
    )  # fmt: skip
    try:
        bearer_token = await tokens.bearer()
    except OAuthError as exc:
        raise oauth_failure(exc) from None
    payload = await fetch_json(
        app.state.fetch, url or "",
        headers={"Authorization": f"Bearer {bearer_token}"} if bearer_token else None,
        max_bytes=MAX_BYTES, total_timeout=TIMEOUT_S,
    )  # fmt: skip
    now = datetime.now(UTC)
    if kind == "base_station_health":
        stations = normalize_base_stations(payload, time_mode=cfg.time_mode, now=now)
        if stations is None:
            msg = "Upstream did not return a JSON array"
            raise UpstreamError(502, "bad_upstream_response", msg)
        rows, bad = stations
        warning = f"{bad} row(s) dropped: invalid id, name or time." if bad else None
        return SourceTestResult(
            adapterType=kind, count=len(rows), sample=[], stations=rows[:SAMPLE], warning=warning
        )
    parsed = normalize_sims(payload, source_id=str(source_id), time_mode=cfg.time_mode)
    if parsed is None:
        raise UpstreamError(502, "bad_upstream_response", "Upstream did not return a JSON array")
    tracks, dropped = parsed
    warning = f"{dropped} row(s) dropped: invalid id, position or time." if dropped else None
    return SourceTestResult(
        adapterType="sims_json", count=len(tracks), sample=tracks[:SAMPLE], warning=warning
    )


def normalise(
    payload: object, kind: str, domain: str, source_id: str
) -> tuple[str, list[NormalizedTrack]]:
    """Pick the normaliser by payload shape, as legacy did, whatever the configured kind."""
    ts = datetime.now(UTC)
    fields = payload if isinstance(payload, dict) else {}
    if isinstance(fields.get("states"), list):
        return "opensky", normalizers.normalize_opensky(payload, source_id=source_id, ts=ts)
    if isinstance(fields.get("ac"), list):
        return "adsb_v2", normalizers.normalize_adsb_v2(payload, source_id=source_id, ts=ts)
    tracks = normalizers.normalize_generic_json(
        payload, source_id=source_id, ts=ts, domain=cast(AssetDomain, domain)
    )
    return kind, tracks


def bearer(secret_enc: bytes | None, settings: Settings) -> dict[str, str] | None:
    if secret_enc is None:
        return None
    try:
        secret = Fernet(settings.secrets_key.get_secret_value()).decrypt(secret_enc).decode()
    except (InvalidToken, UnicodeDecodeError):
        msg = "Stored credential cannot be decrypted with SECRETS_KEY"
        raise UpstreamError(500, "secret_unreadable", msg) from None
    secret = secret.strip()
    return {"Authorization": secret if secret.startswith("Bearer ") else f"Bearer {secret}"}


@router.post("/{source_id}/test")
async def test_source(
    source_id: uuid.UUID, request: Request, db: Db, _: SysAdmin
) -> SourceTestResult:
    row = await db.get(DataSource, source_id)
    if row is None:
        raise HTTPException(404, "Data source not found")
    kind, domain, url, secret_enc = row.adapter_kind, row.domain, row.endpoint_url, row.secret_enc
    config = row.config
    await db.rollback()  # no connection held during the upstream call
    after: dict[str, Any] = {"ok": False, "code": "internal_error"}
    try:
        if kind == "aisstream":
            result = await try_aisstream(secret_enc, config, str(source_id), request)
            after = {"ok": True, "count": result.count}
            return result
        if kind in SIMS_KINDS:
            result = await try_sims(kind, source_id, url, config, secret_enc, request)
            after = {"ok": True, "count": result.count}
            return result
        url = url or (OPENSKY_DEFAULT if kind == "opensky" else None)
        if not url:
            raise UpstreamError(422, "no_endpoint", "Data source has no endpoint URL")
        try:
            scheme = httpx.URL(url).scheme
        except httpx.InvalidURL:
            raise UpstreamError(422, "invalid_url", "Upstream URL is not valid") from None
        if secret_enc is not None and scheme != "https":  # never send the credential in clear
            raise UpstreamError(422, "https_required", "A source with a credential needs https")
        payload = await fetch_json(
            request.app.state.fetch,
            url,
            headers=bearer(secret_enc, request.app.state.settings),
            max_bytes=MAX_BYTES,
            total_timeout=TIMEOUT_S,
        )
        kind, tracks = normalise(payload, kind, domain, str(source_id))
        after = {"ok": True, "count": len(tracks)}
        return SourceTestResult(adapterType=kind, count=len(tracks), sample=tracks[:SAMPLE])
    except UpstreamError as exc:
        after = {"ok": False, "code": exc.code}
        raise
    finally:
        await audit(db, request, "source.test", "data_source", source_id, after=after)
        await db.commit()
