"""Worker env config (SPEC §6.5). Same rules as vtc_api.settings: bad values stop the process at
start, and messages name the field, never the value (they land in container logs)."""

import sys
from pathlib import Path
from typing import Self

from pydantic import Field, SecretStr, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings
from vtc_api.net.safe_fetch import EgressSettings
from vtc_api.settings import PROFILES, Profile


class WorkerSettings(BaseSettings):
    database_url: SecretStr  # runtime role vtc_app; the worker never runs migrations
    redis_url: SecretStr
    app_profile: Profile = "development"
    feature_simulator: bool = False  # FR-10: registers the `simulator` adapter (dev/test only)
    worker_reconcile_interval_s: float = Field(default=30, gt=0)  # full reload, heals lost pub/sub
    worker_queue_batches: int = Field(default=1000, ge=1)
    worker_heartbeat_file: Path = Path("/tmp/vtc-worker.heartbeat")  # compose healthcheck reads it

    @field_validator("database_url")
    @classmethod
    def asyncpg_url(cls, v: SecretStr) -> SecretStr:
        if not v.get_secret_value().startswith("postgresql+asyncpg://"):
            raise ValueError("must start with postgresql+asyncpg://")
        return v

    @field_validator("redis_url")
    @classmethod
    def redis_scheme(cls, v: SecretStr) -> SecretStr:
        if not v.get_secret_value().startswith(("redis://", "rediss://")):
            raise ValueError("must start with redis:// or rediss://")
        return v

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
