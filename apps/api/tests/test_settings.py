"""Settings refuse to start on missing or weak config (SPEC §6.5, gap G2)."""

import os
import subprocess
import sys

import pytest
from api_settings import make_settings
from cryptography.fernet import Fernet
from pydantic import ValidationError


def test_valid_settings_parse_comma_lists() -> None:
    s = make_settings(allowed_origins="https://a.test, https://b.test")
    assert s.allowed_origins == ["https://a.test", "https://b.test"]
    assert s.allowed_hosts == ["vtc.test", "test"]
    assert s.app_profile == "development"
    assert s.api_port == 8000


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("session_secret", "too-short"),
        ("secrets_key", "not-a-fernet-key"),
        ("database_url", "postgresql://vtc@db/vtc"),
        ("redis_url", "http://redis:6379"),
        ("allowed_origins", "*"),
        ("allowed_origins", "vtc.test"),
        ("allowed_hosts", "*"),
        ("app_profile", "staging"),
    ],
)
def test_rejects_invalid_value(field: str, value: str) -> None:
    with pytest.raises(ValidationError) as exc:
        make_settings(**{field: value})
    assert exc.value.errors()[0]["loc"] == (field,)


def test_secrets_hidden_from_repr() -> None:
    assert "9f2c1a7e44b0d3a8" not in repr(make_settings())


def test_process_exits_with_clear_message_on_missing_env() -> None:
    env = {k: v for k, v in os.environ.items() if k not in {"SESSION_SECRET", "REDIS_URL"}}
    env |= {
        "SECRETS_KEY": Fernet.generate_key().decode(),
        "DATABASE_URL": "postgresql+asyncpg://vtc:hunter2@db/vtc",
        "SESSION_SECRET": "short-secret-value",
    }
    result = subprocess.run(
        [sys.executable, "-c", "import vtc_api.main"],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 1
    assert "Invalid configuration" in result.stderr
    assert "SESSION_SECRET" in result.stderr
    assert "REDIS_URL: Field required" in result.stderr
    assert "Traceback" not in result.stderr
    assert "short-secret-value" not in result.stderr
    assert "hunter2" not in result.stderr
