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

import json
import re
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, Self, cast
from urllib.parse import parse_qsl

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, SecretStr, field_validator, model_validator
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException
from vtc_domain import normalizers
from vtc_domain.models import AssetDomain, NormalizedTrack

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import Limit, Offset, Page, checked_url, paged, publish
from vtc_api.db.models import DataSource
from vtc_api.net.upstream import UpstreamError, fetch_json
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
POLL_FLOOR_S = {"opensky": 10, "adsb_v2": 5}
AdapterKind = Literal[  # db.models.ADAPTER_KINDS
    "commercial_ais", "commercial_adsb", "ais_nmea", "adsb_sbs",
    "opensky", "adsb_v2", "simulator", "custom_json",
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
        if secret_keys(v):
            raise ValueError("must not hold credentials: send them in `secret`")
        return v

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
    enabled: bool
    priority: int
    poll_interval_s: int | None
    last_ok_at: datetime | None
    last_error: str | None
    attribution: Attribution | None


def out(row: DataSource) -> SourceOut:
    derived = {
        "has_secret": row.secret_enc is not None,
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


async def save(db: Db, request: Request, row: DataSource, body: SourceIn) -> None:
    if "secret" in body.model_fields_set:  # omitted keeps the stored secret, null clears it
        key = request.app.state.settings.secrets_key.get_secret_value()
        secret = body.secret.get_secret_value().encode() if body.secret else None
        row.secret_enc = Fernet(key).encrypt(secret) if secret else None
    check_endpoint(body.endpoint_url, row.secret_enc is not None)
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


class SourceTestResult(BaseModel):
    ok: Literal[True] = True
    adapterType: str
    count: int
    sample: list[NormalizedTrack]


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
    await db.rollback()  # no connection held during the upstream call
    after: dict[str, Any] = {"ok": False, "code": "internal_error"}
    try:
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
