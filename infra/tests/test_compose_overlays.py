"""Static compose check (no Docker in CI): each overlay sets the profile and TLS certs."""

from pathlib import Path
from typing import Any

import pytest
import yaml

COMPOSE = Path(__file__).parents[1] / "compose"


def load(name: str) -> dict[str, Any]:
    data: dict[str, Any] = yaml.safe_load((COMPOSE / name).read_text())
    return data["services"]


@pytest.mark.parametrize(
    ("overlay", "profile"),
    [("compose.dev.yml", "development"), ("compose.enterprise.yml", "${APP_PROFILE:?")],
)
def test_overlay_sets_profile_on_every_app_service_and_mounts_certs(
    overlay: str, profile: str
) -> None:
    base, over = load("compose.yml"), load(overlay)
    app_services = [s for s, cfg in base.items() if "APP_PROFILE" in cfg.get("environment", {})]
    assert app_services == ["fastapi", "worker"]
    for name in app_services:
        assert over[name]["environment"]["APP_PROFILE"].startswith(profile)
    assert not any("/etc/nginx/certs" in v for v in base["proxy"]["volumes"])
    assert [v for v in over["proxy"]["volumes"] if v.endswith(":/etc/nginx/certs:ro")]


def test_enterprise_overlay_marks_stack_so_api_refuses_development() -> None:
    over = load("compose.enterprise.yml")
    for name in ("fastapi", "worker"):
        assert over[name]["environment"]["DEPLOY_STACK"] == "enterprise"


def test_dev_overlay_enables_simulator_and_mailpit() -> None:
    dev = load("compose.dev.yml")
    assert dev["fastapi"]["environment"]["FEATURE_SIMULATOR"] == "true"
    assert dev["mailpit"]["ports"] == ["127.0.0.1:${MAILPIT_UI_PORT:-8025}:8025"]


def test_app_runs_as_runtime_role_and_only_fastapi_migrates_as_owner() -> None:
    base = load("compose.yml")
    for name in ("fastapi", "worker"):
        env = base[name]["environment"]
        assert env["DATABASE_URL"].startswith("postgresql+asyncpg://vtc_app:")
        assert ("MIGRATION_DATABASE_URL" in env) == (name == "fastapi")
    command = " ".join(base["fastapi"]["command"])
    migrate, serve = command.split("unset MIGRATION_DATABASE_URL VTC_APP_DB_PASSWORD &&")
    assert 'DATABASE_URL="$$MIGRATION_DATABASE_URL" python -m vtc_api.db upgrade head' in migrate
    assert "exec uvicorn" in serve


def test_worker_gets_minimal_env_and_time_to_drain() -> None:
    base = load("compose.yml")
    env = base["worker"]["environment"]
    for name in ("SESSION_SECRET", "SECRETS_KEY", "OIDC_CLIENT_SECRET", "ARCGIS_TOKENS"):
        assert name not in env
        assert name in base["fastapi"]["environment"]
    assert {"DATABASE_URL", "REDIS_URL", "EGRESS_ALLOWLIST", "FEATURE_SIMULATOR"} <= set(env)
    assert base["worker"]["stop_grace_period"] == "15s"
