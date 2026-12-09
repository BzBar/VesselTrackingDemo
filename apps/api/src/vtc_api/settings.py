"""Environment config (SPEC §6.5). Invalid or missing values stop the process at start (gap G2)."""

import base64
import json
import re
import sys
from pathlib import Path
from typing import Annotated, Literal, NamedTuple, Self
from urllib.parse import urlsplit

from cryptography.fernet import Fernet
from pydantic import Field, SecretStr, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode

from vtc_api.net.safe_fetch import EgressSettings

SQLITE_SCHEME = "sqlite+aiosqlite://"  # profile local only (vtc_api.local)
FAKEREDIS_SCHEME = "fakeredis://"

CommaList = Annotated[list[str], NoDecode]
Profile = Literal["local", "development", "enterprise_test", "production"]


class ProfileDefaults(NamedTuple):
    docs: bool
    hsts: bool
    simulator_allowed: bool
    secure_cookies: bool  # development drops Secure only for plain-http requests


# Everything that differs per APP_PROFILE by default (SPEC §5.10). Env can only override docs.
PROFILES: dict[Profile, ProfileDefaults] = {
    "local": ProfileDefaults(docs=True, hsts=False, simulator_allowed=True, secure_cookies=False),
    "development": ProfileDefaults(
        docs=True, hsts=False, simulator_allowed=True, secure_cookies=False
    ),
    "enterprise_test": ProfileDefaults(
        docs=True, hsts=True, simulator_allowed=True, secure_cookies=True
    ),
    "production": ProfileDefaults(
        docs=False, hsts=True, simulator_allowed=False, secure_cookies=True
    ),
}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}
# Word-bounded "dev" so random keys/passwords rarely trip it; hex secrets never contain "v".
PLACEHOLDER = re.compile(r"change-?me|example|placeholder|\bdev\b", re.IGNORECASE)
# Distinct-symbol floors: `openssl rand -hex 32` has ~16, a random Fernet key's 32 bytes ~30.
MIN_DISTINCT_SESSION_CHARS = 10
MIN_DISTINCT_KEY_BYTES = 16


class Settings(BaseSettings):
    # Messages below never echo the value: they end up in startup logs.
    session_secret: SecretStr
    secrets_key: SecretStr
    database_url: SecretStr
    redis_url: SecretStr
    allowed_origins: CommaList = Field(min_length=1)
    allowed_hosts: CommaList = Field(min_length=1)
    app_profile: Profile = "development"
    api_port: int = Field(default=8000, ge=1, le=65535)
    auth_mode: Literal["session", "none"] = "session"  # none = no login (local profile only)
    feature_simulator: bool = False
    web_dist_dir: Path | None = None  # profile local: serve the built web app from here
    docs_enabled: bool | None = None  # None = profile default
    app_version: str = ""  # image build arg (commit SHA); empty = package version
    deploy_stack: Literal["dev", "enterprise"] | None = None  # set by the compose overlay
    # Auth (T-103, SPEC §5.7). Counters live in Redis, so they survive API restarts.
    session_idle_minutes: int = Field(default=30, ge=1)
    session_absolute_hours: int = Field(default=12, ge=1)
    login_window_minutes: int = Field(default=15, ge=1)  # failure counting window
    login_ip_max_failures: int = Field(default=30, ge=1)  # per client IP per window
    lockout_max_failures: int = Field(default=5, ge=1)  # per account per window
    lockout_minutes: int = Field(default=15, ge=1)
    # Per uvicorn process (T-208): N workers allow up to N x this many sockets per session.
    ws_max_sockets_per_session: int = Field(default=5, ge=1)
    # Wind grid (T-107). Defaults = legacy Thailand grid; at most 20x20 points per upstream call.
    weather_lat_min: float = Field(default=5.5, ge=-90, le=90)
    weather_lat_max: float = Field(default=15.5, ge=-90, le=90)
    weather_lon_min: float = Field(default=96.5, ge=-180, le=180)
    weather_lon_max: float = Field(default=105.5, ge=-180, le=180)
    weather_grid_cols: int = Field(default=7, ge=2, le=20)
    weather_grid_rows: int = Field(default=7, ge=2, le=20)
    # ArcGIS tokens by host (T-108), JSON: {"gis.corp.internal": "<token>"}. Kept in env like the
    # other secrets; sent upstream as X-Esri-Authorization to that host only, never to the browser.
    arcgis_tokens: Annotated[dict[str, SecretStr], NoDecode] = {}

    @property
    def docs(self) -> bool:
        return PROFILES[self.app_profile].docs if self.docs_enabled is None else self.docs_enabled

    @property
    def hsts(self) -> bool:
        return PROFILES[self.app_profile].hsts

    @property
    def secure_cookies(self) -> bool:
        return PROFILES[self.app_profile].secure_cookies

    @field_validator("allowed_origins", "allowed_hosts", mode="before")
    @classmethod
    def split_commas(cls, v: object) -> object:
        return [p.strip() for p in v.split(",") if p.strip()] if isinstance(v, str) else v

    @field_validator("arcgis_tokens", mode="before")
    @classmethod
    def tokens_json(cls, v: object) -> object:
        if not isinstance(v, str):
            return v
        try:
            return json.loads(v) if v.strip() else {}  # compose passes "" when unset
        except ValueError:
            raise ValueError('must be a JSON object: {"host": "token"}') from None

    @field_validator("arcgis_tokens")
    @classmethod
    def token_hosts(cls, v: dict[str, SecretStr]) -> dict[str, SecretStr]:
        hosts = {k.strip().lower().rstrip("."): t for k, t in v.items()}
        if any(not h or not h.isascii() or ":" in h or "/" in h for h in hosts):
            raise ValueError("keys must be ASCII host names (no scheme or port)")
        return hosts

    @field_validator("session_secret")
    @classmethod
    def secret_long_enough(cls, v: SecretStr) -> SecretStr:
        if len(v.get_secret_value().encode()) < 32:
            raise ValueError("must be at least 32 bytes (e.g. `openssl rand -hex 32`)")
        return v

    @field_validator("secrets_key")
    @classmethod
    def valid_fernet_key(cls, v: SecretStr) -> SecretStr:
        try:
            Fernet(v.get_secret_value())
        except ValueError:
            raise ValueError("must be a Fernet key (Fernet.generate_key())") from None
        return v

    @field_validator("database_url")
    @classmethod
    def asyncpg_url(cls, v: SecretStr) -> SecretStr:
        if not v.get_secret_value().startswith(("postgresql+asyncpg://", SQLITE_SCHEME)):
            raise ValueError("must start with postgresql+asyncpg:// (or sqlite+aiosqlite://)")
        return v

    @field_validator("redis_url")
    @classmethod
    def redis_scheme(cls, v: SecretStr) -> SecretStr:
        if not v.get_secret_value().startswith(("redis://", "rediss://", FAKEREDIS_SCHEME)):
            raise ValueError("must start with redis:// or rediss:// (or fakeredis://)")
        return v

    @field_validator("allowed_origins")
    @classmethod
    def explicit_origins(cls, v: list[str]) -> list[str]:
        if any(not o.startswith(("https://", "http://")) or "*" in o for o in v):
            raise ValueError("must be explicit http(s):// origins, no wildcard")
        return v

    @field_validator("allowed_hosts")
    @classmethod
    def no_catch_all_host(cls, v: list[str]) -> list[str]:
        if "*" in v:
            raise ValueError("must list host names, not *")
        return v

    @model_validator(mode="after")
    def weather_bounds(self) -> Self:
        if self.weather_lat_min >= self.weather_lat_max:
            raise ValueError("WEATHER_LAT_MIN must be below WEATHER_LAT_MAX")
        if self.weather_lon_min >= self.weather_lon_max:
            raise ValueError("WEATHER_LON_MIN must be below WEATHER_LON_MAX")
        return self

    @model_validator(mode="after")
    def profile_guards(self) -> Self:
        """Refuse unsafe config outside development (SPEC §5.10). Names fields, never values."""
        profile, problems = self.app_profile, []
        if self.deploy_stack == "enterprise" and profile == "development":
            problems.append(
                "DEPLOY_STACK=enterprise needs APP_PROFILE enterprise_test or production"
            )
        if self.auth_mode == "none" and profile != "local":
            problems.append("AUTH_MODE=none needs APP_PROFILE local")
        if self.web_dist_dir and profile != "local":
            problems.append("WEB_DIST_DIR needs APP_PROFILE local")
        if profile != "local":  # single-process stand-ins (vtc_api.local)
            if self.database_url.get_secret_value().startswith(SQLITE_SCHEME):
                problems.append("a sqlite DATABASE_URL needs APP_PROFILE local")
            if self.redis_url.get_secret_value().startswith(FAKEREDIS_SCHEME):
                problems.append("a fakeredis:// REDIS_URL needs APP_PROFILE local")
        if self.feature_simulator and not PROFILES[profile].simulator_allowed:
            problems.append("FEATURE_SIMULATOR must be false")
        if profile == "production":
            if self.docs_enabled:
                problems.append("DOCS_ENABLED must not be true")
            if LOCAL_HOSTS & set(self.allowed_hosts):
                problems.append("ALLOWED_HOSTS must not contain localhost/127.0.0.1")
            if LOCAL_HOSTS & {urlsplit(o).hostname for o in self.allowed_origins}:
                problems.append("ALLOWED_ORIGINS must not contain localhost/127.0.0.1")
        if profile not in ("local", "development"):
            db_password = urlsplit(self.database_url.get_secret_value()).password or ""
            secrets = {
                "SESSION_SECRET": self.session_secret.get_secret_value(),
                "SECRETS_KEY": self.secrets_key.get_secret_value(),
                "DATABASE_URL": db_password,
            }
            problems += [
                f"{name} looks like a placeholder (change-me/example/dev)"
                for name, value in secrets.items()
                if PLACEHOLDER.search(value)
            ]
            session = self.session_secret.get_secret_value()
            if len(set(session)) < MIN_DISTINCT_SESSION_CHARS:
                problems.append("SESSION_SECRET is too weak (use `openssl rand -hex 32`)")
            key = base64.urlsafe_b64decode(self.secrets_key.get_secret_value())
            if len(set(key)) < MIN_DISTINCT_KEY_BYTES:
                problems.append("SECRETS_KEY is too weak (use Fernet.generate_key())")
        if problems:
            raise ValueError(f"{profile} profile refuses: " + "; ".join(problems))
        return self


def load_settings() -> Settings:
    try:
        EgressSettings()  # validated here too, so a bad allowlist is reported like the rest
        return Settings()  # type: ignore[call-arg]  # values come from the environment
    except ValidationError as exc:
        lines = [
            f"  {'.'.join(map(str, e['loc'])).upper() or 'APP_PROFILE'}: {e['msg']}"
            for e in exc.errors(include_input=False, include_url=False)
        ]
        sys.exit("Invalid configuration:\n" + "\n".join(lines))
