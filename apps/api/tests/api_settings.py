"""Shared test helper (not a conftest: vtc_domain owns that module name for mypy)."""

from typing import Any

from cryptography.fernet import Fernet
from vtc_api.settings import Settings


def make_settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "session_secret": "s" * 32,
        "secrets_key": Fernet.generate_key().decode(),
        "database_url": "postgresql+asyncpg://vtc:pw@db:5432/vtc",
        "redis_url": "redis://redis:6379/0",
        "allowed_origins": "https://vtc.test",
        "allowed_hosts": "vtc.test,test",
        **overrides,
    }
    return Settings(**values)
