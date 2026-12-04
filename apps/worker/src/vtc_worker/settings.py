"""Worker env config (SPEC §6.5). Same rules as vtc_api.settings: bad values stop the process at
start, and messages name the field, never the value (they land in container logs)."""

import sys
from pathlib import Path

from pydantic import Field, SecretStr, ValidationError, field_validator
from pydantic_settings import BaseSettings
from vtc_api.net.safe_fetch import EgressSettings


class WorkerSettings(BaseSettings):
    database_url: SecretStr  # runtime role vtc_app; the worker never runs migrations
    redis_url: SecretStr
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


def load_settings() -> tuple[WorkerSettings, EgressSettings]:
    try:
        return WorkerSettings(), EgressSettings()  # type: ignore[call-arg]  # values from env
    except ValidationError as exc:
        lines = [
            f"  {'.'.join(map(str, e['loc'])).upper()}: {e['msg']}"
            for e in exc.errors(include_input=False, include_url=False)
        ]
        sys.exit("Invalid configuration:\n" + "\n".join(lines))
