"""Data source test (SPEC §5.7, §6.2; T-108), ported from legacy/server.ts `/api/feeds/test`.

Gap G5: the browser sends only the source id. The stored credential (`secret_enc`, Fernet with
SECRETS_KEY) is decrypted here, sent upstream as a Bearer token via safe_fetch, and never returned,
logged or audited. The reply is a count and a few normalised tracks, never the raw upstream body.
Legacy MetOcean/radar detection is not ported: those payloads normalise to zero tracks.
"""

import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal, cast

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from starlette.exceptions import HTTPException
from vtc_domain import normalizers
from vtc_domain.models import AssetDomain, NormalizedTrack

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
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
