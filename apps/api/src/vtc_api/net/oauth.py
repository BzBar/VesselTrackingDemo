"""OAuth 2.0 for the SIMS source (DL-05): authorization code + PKCE (browser) or client
credentials, refresh-token rotation, OIDC discovery. Shared by the API (connect flow, source
test) and the worker (polling).

Every request goes through safe_fetch (egress allowlists, vetted IP, size and time caps). Tokens,
codes and the client secret are in no log line, exception text or response: failures end as an
OAuthError whose text is a fixed code. The client secret (`secret_enc`) and the refresh token
(`oauth_refresh_enc`) are Fernet tokens (SECRETS_KEY).
"""

import base64
import hashlib
import json
import secrets
import time
from collections.abc import Awaitable, Callable
from typing import Any, Literal, Protocol, Self
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from cryptography.fernet import Fernet, InvalidToken
from pydantic import BaseModel, ConfigDict, Field, model_validator
from vtc_domain.sims import valid_time_mode

from vtc_api.net.safe_fetch import SafeFetchError, SafeResponse

Fetch = Callable[..., Awaitable[SafeResponse]]
TOKEN_TIMEOUT_S = 10.0
MAX_BYTES = 256 * 1024
EXPIRY_MARGIN_S = 60.0
DEFAULT_EXPIRES_S = 3600.0
RECONNECT_ERRORS = {"invalid_grant", "invalid_token", "interaction_required"}


class OAuthError(Exception):
    """Health text: a fixed code. `reconnect`: the stored refresh token is no longer good."""

    def __init__(self, code: str, *, reconnect: bool = False) -> None:
        super().__init__(code)
        self.reconnect = reconnect


class SimsConfig(BaseModel):
    """data_sources.config of `sims_json`. No secrets: the client secret is the source `secret`."""

    model_config = ConfigDict(extra="forbid")
    time_mode: str = "wallclock_utc"
    auth_mode: Literal["none", "oauth2_client_credentials", "oauth2_browser"] = "none"
    authorize_url: str | None = Field(default=None, max_length=2048)
    token_url: str | None = Field(default=None, max_length=2048)
    oidc_discovery_url: str | None = Field(default=None, max_length=2048)
    client_id: str | None = Field(default=None, max_length=512)
    scope: str | None = Field(default=None, max_length=512)

    @model_validator(mode="after")
    def complete(self) -> Self:
        if not valid_time_mode(self.time_mode):
            raise ValueError("time_mode: wallclock_utc, as_is or wallclock_tz:<IANA zone>")
        if self.auth_mode == "none":
            return self
        browser = self.auth_mode == "oauth2_browser"
        if not self.client_id:
            raise ValueError("client_id is required")
        if not (self.token_url or self.oidc_discovery_url):
            raise ValueError("token_url or oidc_discovery_url is required")
        if browser and not (self.authorize_url or self.oidc_discovery_url):
            raise ValueError("authorize_url or oidc_discovery_url is required")
        return self

    @property
    def urls(self) -> list[str]:
        return [u for u in (self.authorize_url, self.token_url, self.oidc_discovery_url) if u]


class RefreshStore(Protocol):
    """Where the Fernet-encrypted refresh token lives (data_sources.oauth_refresh_enc)."""

    async def load(self) -> bytes | None: ...

    async def save(self, token_enc: bytes) -> None: ...


def pkce_pair() -> tuple[str, str]:
    """(verifier, S256 challenge)."""
    verifier = secrets.token_urlsafe(64)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return verifier, base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def authorize_redirect(
    authorize_url: str, *, client_id: str, redirect_uri: str, scope: str | None, state: str,
    challenge: str,
) -> str:  # fmt: skip
    parts = urlsplit(authorize_url)
    query = parse_qsl(parts.query, keep_blank_values=True) + [
        ("response_type", "code"), ("client_id", client_id), ("redirect_uri", redirect_uri),
        ("state", state), ("code_challenge", challenge), ("code_challenge_method", "S256"),
    ] + ([("scope", scope)] if scope else [])  # fmt: skip
    return urlunsplit(parts._replace(query=urlencode(query)))


def open_secret(enc: bytes | None, secrets_key: str) -> str | None:
    if enc is None:
        return None
    try:
        return Fernet(secrets_key).decrypt(enc).decode().strip()
    except (InvalidToken, ValueError):
        raise OAuthError("secret_unreadable") from None


async def _json(fetch: Fetch, url: str, **kwargs: Any) -> tuple[int, Any]:
    try:
        resp = await fetch(url, max_bytes=MAX_BYTES, total_timeout=TOKEN_TIMEOUT_S, **kwargs)
    except SafeFetchError as exc:
        raise OAuthError(exc.code.value) from None
    try:
        return resp.status_code, json.loads(resp.content)
    except (ValueError, RecursionError):
        return resp.status_code, None


async def endpoints(cfg: SimsConfig, fetch: Fetch) -> tuple[str | None, str]:
    """(authorize URL, token URL): explicit values win, else OIDC discovery."""
    authorize, token = cfg.authorize_url, cfg.token_url
    if cfg.oidc_discovery_url and not (authorize and token):
        status, doc = await _json(fetch, cfg.oidc_discovery_url)
        found = doc if status == 200 and isinstance(doc, dict) else {}
        authorize = authorize or found.get("authorization_endpoint")
        token = token or found.get("token_endpoint")
    if not isinstance(token, str) or not token or not isinstance(authorize or "", str):
        raise OAuthError("discovery_failed")
    return authorize or None, token


class Token(BaseModel):
    access_token: str
    expires_in: float
    refresh_token: str | None


async def request_token(fetch: Fetch, token_url: str, form: dict[str, str]) -> Token:
    status, doc = await _json(fetch, token_url, form=form)
    body: dict[str, Any] = doc if isinstance(doc, dict) else {}
    if status != 200:
        if body.get("error") in RECONNECT_ERRORS:
            raise OAuthError("token_rejected", reconnect=True)
        raise OAuthError(f"token_http_{status}")
    access, expires, refresh = (
        body.get("access_token"),
        body.get("expires_in"),
        body.get("refresh_token"),
    )
    if not isinstance(access, str) or not access:
        raise OAuthError("bad_token_response")
    ok = isinstance(expires, int | float) and not isinstance(expires, bool) and expires > 0
    return Token(
        access_token=access,
        expires_in=float(expires) if ok else DEFAULT_EXPIRES_S,  # type: ignore[arg-type]
        refresh_token=refresh if isinstance(refresh, str) and refresh else None,
    )


def client_form(cfg: SimsConfig, client_secret: str | None) -> dict[str, str]:
    form = {"client_id": cfg.client_id or ""}
    if client_secret:
        form["client_secret"] = client_secret
    if cfg.scope:
        form["scope"] = cfg.scope
    return form


async def exchange_code(
    cfg: SimsConfig, fetch: Fetch, *, code: str, verifier: str, redirect_uri: str,
    client_secret: str | None,
) -> Token:  # fmt: skip
    _, token_url = await endpoints(cfg, fetch)
    form = client_form(cfg, client_secret) | {
        "grant_type": "authorization_code", "code": code, "code_verifier": verifier,
        "redirect_uri": redirect_uri,
    }  # fmt: skip
    return await request_token(fetch, token_url, form)


class AccessTokens:
    """Bearer tokens for one source: cached until shortly before expiry, then refreshed.
    A rotated refresh token is saved to `store` at once; the stored token is re-read on every
    refresh, so a reconnect is picked up without restarting the adapter."""

    def __init__(
        self, cfg: SimsConfig, fetch: Fetch, *, secrets_key: str, client_secret_enc: bytes | None,
        store: RefreshStore | None, clock: Callable[[], float] = time.monotonic,
    ) -> None:  # fmt: skip
        self._cfg, self._fetch, self._key, self._secret_enc = (
            cfg,
            fetch,
            secrets_key,
            client_secret_enc,
        )
        self._store, self._clock = store, clock
        self._access: str | None = None
        self._expires = 0.0

    def invalidate(self) -> None:
        self._access = None

    async def bearer(self) -> str | None:
        """None without auth; OAuthError when no token can be had."""
        cfg = self._cfg
        if cfg.auth_mode == "none":
            return None
        if self._access and self._clock() < self._expires - EXPIRY_MARGIN_S:
            return self._access
        _, token_url = await endpoints(cfg, self._fetch)
        form = client_form(cfg, open_secret(self._secret_enc, self._key))
        old: str | None = None
        if cfg.auth_mode == "oauth2_client_credentials":
            form["grant_type"] = "client_credentials"
        else:
            old = open_secret(await self._store.load() if self._store else None, self._key)
            if old is None:
                raise OAuthError("not_connected", reconnect=True)
            form |= {"grant_type": "refresh_token", "refresh_token": old}
        token = await request_token(self._fetch, token_url, form)
        if cfg.auth_mode == "oauth2_browser" and token.refresh_token not in (None, old):
            assert self._store and token.refresh_token
            await self._store.save(Fernet(self._key).encrypt(token.refresh_token.encode()))
        self._access = token.access_token
        self._expires = self._clock() + token.expires_in
        return self._access
