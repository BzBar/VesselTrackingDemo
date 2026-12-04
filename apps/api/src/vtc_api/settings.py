"""Environment config (SPEC §6.5). Invalid or missing values stop the process at start (gap G2)."""

import sys
from typing import Annotated, Literal

from cryptography.fernet import Fernet
from pydantic import Field, SecretStr, ValidationError, field_validator
from pydantic_settings import BaseSettings, NoDecode

CommaList = Annotated[list[str], NoDecode]


class Settings(BaseSettings):
    # Messages below never echo the value: they end up in startup logs.
    session_secret: SecretStr
    secrets_key: SecretStr
    database_url: SecretStr
    redis_url: SecretStr
    allowed_origins: CommaList = Field(min_length=1)
    allowed_hosts: CommaList = Field(min_length=1)
    app_profile: Literal["development", "enterprise_test", "production"] = "development"
    api_port: int = Field(default=8000, ge=1, le=65535)

    @field_validator("allowed_origins", "allowed_hosts", mode="before")
    @classmethod
    def split_commas(cls, v: object) -> object:
        return [p.strip() for p in v.split(",") if p.strip()] if isinstance(v, str) else v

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
        if not v.get_secret_value().startswith("postgresql+asyncpg://"):
            raise ValueError("must start with postgresql+asyncpg://")
        return v

    @field_validator("redis_url")
    @classmethod
    def redis_scheme(cls, v: SecretStr) -> SecretStr:
        if not v.get_secret_value().startswith(("redis://", "rediss://")):
            raise ValueError("must start with redis:// or rediss://")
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


def load_settings() -> Settings:
    try:
        return Settings()  # type: ignore[call-arg]  # values come from the environment
    except ValidationError as exc:
        lines = [
            f"  {'.'.join(map(str, e['loc'])).upper()}: {e['msg']}"
            for e in exc.errors(include_input=False, include_url=False)
        ]
        sys.exit("Invalid configuration:\n" + "\n".join(lines))
