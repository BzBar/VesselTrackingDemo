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
    assert app_services == ["api", "fastapi", "worker"]
    for name in app_services:
        assert over[name]["environment"]["APP_PROFILE"].startswith(profile)
    assert not any("/etc/nginx/certs" in v for v in base["proxy"]["volumes"])
    assert [v for v in over["proxy"]["volumes"] if v.endswith(":/etc/nginx/certs:ro")]


def test_enterprise_overlay_marks_stack_so_api_refuses_development() -> None:
    over = load("compose.enterprise.yml")
    for name in ("api", "fastapi", "worker"):
        assert over[name]["environment"]["DEPLOY_STACK"] == "enterprise"


def test_dev_overlay_enables_simulator_and_mailpit() -> None:
    dev = load("compose.dev.yml")
    assert dev["fastapi"]["environment"]["FEATURE_SIMULATOR"] == "true"
    assert dev["mailpit"]["ports"] == ["127.0.0.1:${MAILPIT_UI_PORT:-8025}:8025"]
