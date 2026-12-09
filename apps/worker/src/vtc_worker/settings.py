"""Worker env config (SPEC §6.5). Same rules as vtc_api.settings: bad values stop the process at
start, and messages name the field, never the value (they land in container logs)."""

import sys
from pathlib import Path
from typing import Self

from pydantic import Field, SecretStr, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings
from vtc_api.net.safe_fetch import EgressSettings
from vtc_api.settings import FAKEREDIS_SCHEME, PROFILES, SQLITE_SCHEME, Profile


class WorkerSettings(BaseSettings):
    database_url: SecretStr  # runtime role vtc_app; the worker never runs migrations
    redis_url: SecretStr
    app_profile: Profile = "development"
    feature_simulator: bool = False  # FR-10: registers the `simulator` adapter (dev/test only)
    worker_reconcile_interval_s: float = Field(default=30, gt=0)  # full reload, heals lost pub/sub
    worker_queue_max_tracks: int = Field(default=20_000, ge=1)  # ~10 s of 2k tracks at 1 Hz
    # Fusion (vtc_worker.fusion). NFR-6: the trail never covers more than 30 minutes.
    trail_minutes: int = Field(default=30, ge=1, le=30)
    fusion_hold_down_s: float = Field(default=60, gt=0)  # higher-ranked source keeps the track
    fusion_stale_after_s: float = Field(default=180, gt=0)  # free feeds poll every 60 s
    fusion_expire_after_s: float = Field(default=900, gt=0)  # then out of Redis
    fusion_snapshot_interval_s: float = Field(default=15, gt=0)  # assets.last_* write
    # Prometheus scrape port (T-402), internal network only: no published port. 0 = off.
    worker_metrics_port: int = Field(default=9464, ge=0, le=65535)
    worker_heartbeat_file: Path = Path("/tmp/vtc-worker.heartbeat")  # compose healthcheck reads it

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

    @model_validator(mode="after")
    def expire_after_stale(self) -> Self:
        if self.fusion_expire_after_s <= self.fusion_stale_after_s:
            raise ValueError("FUSION_EXPIRE_AFTER_S must be greater than FUSION_STALE_AFTER_S")
        return self

    @model_validator(mode="after")
    def local_backends(self) -> Self:
        """Same refusal as vtc_api.settings.profile_guards: sqlite/fakeredis are profile local."""
        if self.app_profile != "local" and (
            self.database_url.get_secret_value().startswith(SQLITE_SCHEME)
            or self.redis_url.get_secret_value().startswith(FAKEREDIS_SCHEME)
        ):
            raise ValueError(
                "a sqlite DATABASE_URL / fakeredis:// REDIS_URL needs APP_PROFILE local"
            )
        return self

    @model_validator(mode="after")
    def simulator_allowed(self) -> Self:
        """Same refusal as vtc_api.settings.profile_guards (SPEC §5.10)."""
        if self.feature_simulator and not PROFILES[self.app_profile].simulator_allowed:
            raise ValueError(f"{self.app_profile} profile refuses: FEATURE_SIMULATOR must be false")
        return self


def load_settings() -> tuple[WorkerSettings, EgressSettings]:
    try:
        return WorkerSettings(), EgressSettings()  # type: ignore[call-arg]  # values from env
    except ValidationError as exc:
        lines = [
            f"  {'.'.join(map(str, e['loc'])).upper() or 'APP_PROFILE'}: {e['msg']}"
            for e in exc.errors(include_input=False, include_url=False)
        ]
        sys.exit("Invalid configuration:\n" + "\n".join(lines))
