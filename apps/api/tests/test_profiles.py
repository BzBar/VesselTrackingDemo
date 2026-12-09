"""APP_PROFILE defaults, startup guards and public runtime config (SPEC §5.10, §6.5)."""

import base64
import os
import subprocess
import sys
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from cryptography.fernet import Fernet
from pydantic import ValidationError
from vtc_api.app import create_app


async def ok() -> None:
    return None


def guard_errors(**kw: Any) -> str:
    with pytest.raises(ValidationError) as exc:
        make_settings(**kw)
    return str(exc.value)


def test_profile_defaults() -> None:
    dev, test, prod = (
        make_settings(app_profile=p) for p in ("development", "enterprise_test", "production")
    )
    assert (dev.docs, dev.hsts, dev.feature_simulator) == (True, False, False)
    assert (test.docs, test.hsts) == (True, True)
    assert (prod.docs, prod.hsts) == (False, True)


def test_docs_override_outside_production() -> None:
    assert make_settings(docs_enabled=False).docs is False


@pytest.mark.parametrize("profile", ["development", "enterprise_test"])
def test_simulator_allowed_in_dev_and_test(profile: str) -> None:
    assert make_settings(app_profile=profile, feature_simulator=True).feature_simulator


@pytest.mark.parametrize(
    ("override", "needle"),
    [
        ({"feature_simulator": True}, "FEATURE_SIMULATOR"),
        ({"docs_enabled": True}, "DOCS_ENABLED"),
        ({"allowed_hosts": "vtc.corp,localhost"}, "ALLOWED_HOSTS"),
        ({"allowed_hosts": "127.0.0.1"}, "ALLOWED_HOSTS"),
        ({"allowed_origins": "https://localhost:8443"}, "ALLOWED_ORIGINS"),
        ({"allowed_origins": "http://127.0.0.1"}, "ALLOWED_ORIGINS"),
    ],
)
def test_production_refuses(override: dict[str, Any], needle: str) -> None:
    assert needle in guard_errors(app_profile="production", **override)


@pytest.mark.parametrize("profile", ["enterprise_test", "production"])
@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("session_secret", "change-me-change-me-change-me-change-me"),
        ("session_secret", "this-is-an-EXAMPLE-session-secret-value"),
        ("session_secret", "dev-session-secret-0123456789abcdef0123"),
        ("database_url", "postgresql+asyncpg://vtc:changeme@db:5432/vtc"),
    ],
)
def test_non_dev_refuses_placeholder_secrets(profile: str, field: str, value: str) -> None:
    msg = guard_errors(app_profile=profile, **{field: value})
    assert field.upper() in msg
    assert value not in msg


@pytest.mark.parametrize("profile", ["enterprise_test", "production"])
@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("session_secret", "a" * 32),
        ("session_secret", "ab" * 32),
        ("secrets_key", base64.urlsafe_b64encode(bytes(32)).decode()),
    ],
)
def test_non_dev_refuses_low_entropy_secrets(profile: str, field: str, value: str) -> None:
    msg = guard_errors(app_profile=profile, **{field: value})
    assert f"{field.upper()} is too weak" in msg
    assert value not in msg


def test_low_entropy_secret_ok_in_development() -> None:
    make_settings(session_secret="a" * 32)


def test_enterprise_stack_refuses_development_profile() -> None:
    msg = guard_errors(app_profile="development", deploy_stack="enterprise")
    assert "DEPLOY_STACK=enterprise needs APP_PROFILE enterprise_test or production" in msg


def test_enterprise_stack_runs_enterprise_test() -> None:
    make_settings(app_profile="enterprise_test", deploy_stack="enterprise")


def test_placeholder_secret_ok_in_development() -> None:
    make_settings(session_secret="dev-session-secret-0123456789abcdef0123")


def test_placeholder_check_ignores_db_host_and_name() -> None:
    url = "postgresql+asyncpg://vtc:9f2c1a7e44b0d3@dev-db:5432/vtc_dev"
    make_settings(app_profile="production", database_url=url)


def test_enterprise_test_allows_localhost() -> None:
    make_settings(app_profile="enterprise_test", allowed_hosts="localhost")


def test_production_simulator_exits_with_clear_message() -> None:
    env = os.environ | {
        "APP_PROFILE": "production",
        "FEATURE_SIMULATOR": "true",
        "SESSION_SECRET": "change-me-change-me-change-me-change-me",
        "SECRETS_KEY": Fernet.generate_key().decode(),
        "DATABASE_URL": "postgresql+asyncpg://vtc:hunter2@db/vtc",
        "REDIS_URL": "redis://redis:6379/0",
        "ALLOWED_ORIGINS": "https://vtc.corp",
        "ALLOWED_HOSTS": "vtc.corp",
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
    assert "APP_PROFILE" in result.stderr
    assert "FEATURE_SIMULATOR" in result.stderr
    assert "SESSION_SECRET" in result.stderr
    assert "Traceback" not in result.stderr
    assert "change-me-change-me" not in result.stderr
    assert "hunter2" not in result.stderr


async def get_public_config(**kw: Any) -> httpx.Response:
    app = create_app(make_settings(**kw), probes={"postgres": ok})
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://vtc.test") as c:
        return await c.get("/api/v1/config/public")


async def test_public_config_shape() -> None:
    r = await get_public_config(feature_simulator=True, app_version="abc1234")
    assert r.status_code == 200
    assert r.json() == {
        "profile": "development",
        "authMode": "session",
        "features": {"simulator": True},
        "version": "abc1234",
    }
    assert r.headers["cache-control"] == "public, max-age=60"


async def test_public_config_version_falls_back_to_package_metadata() -> None:
    r = await get_public_config(app_profile="production")
    assert r.json()["profile"] == "production"
    assert r.json()["features"] == {"simulator": False}
    assert r.json()["version"] == "0.0.0"
