"""Observability profile (T-402): static compose checks, plus promtool on the rules via Docker."""

import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

COMPOSE = Path(__file__).parents[1] / "compose"
OBS = COMPOSE / "observability"
PROMETHEUS_IMAGE = "prom/prometheus:v3.5.0"  # same as compose.observability.yml


def services() -> dict[str, Any]:
    data: dict[str, Any] = yaml.safe_load((COMPOSE / "compose.observability.yml").read_text())
    return data["services"]


def test_every_service_is_profiled_pinned_and_published_on_loopback_only() -> None:
    for name, cfg in services().items():
        assert cfg["profiles"] == ["observability"], name
        assert re.search(r":v?\d+\.\d+\.\d+$", cfg["image"]), name
        for port in cfg.get("ports", []):
            assert port.startswith("127.0.0.1:"), name
    assert {n for n, c in services().items() if c.get("ports")} == {"grafana", "prometheus"}


def test_grafana_has_no_default_password() -> None:
    grafana = services()["grafana"]
    assert grafana["environment"]["GF_SECURITY_ADMIN_PASSWORD"] == "${GRAFANA_ADMIN_PASSWORD:-}"
    assert '[ -n "$$GF_SECURITY_ADMIN_PASSWORD" ] ||' in grafana["entrypoint"][-1]
    assert grafana["environment"]["GF_AUTH_ANONYMOUS_ENABLED"] == "false"


def test_dashboard_and_alerts_use_metrics_the_apps_export() -> None:
    exported = set()
    for src in Path(__file__).parents[2].glob("apps/*/src/**/*.py"):
        exported |= set(re.findall(r'(?:Counter|Gauge|Histogram)\(\s*"(vtc_\w+)"', src.read_text()))
    dashboard = (OBS / "grafana" / "dashboards" / "vtc-overview.json").read_text()
    used = set(re.findall(r"vtc_\w+", dashboard + (OBS / "alerts.yml").read_text()))
    suffix = re.compile(r"_(total|bucket|count|sum)$")
    assert {suffix.sub("", m) for m in used} <= exported
    assert {"vtc_ingest_tracks", "vtc_fusion_lag_seconds", "vtc_ws_clients"} <= exported
    assert json.loads(dashboard)["uid"] == "vtc-overview"


@pytest.mark.integration
def test_promtool_checks_config_and_alert_unit_tests() -> None:
    docker = shutil.which("docker")
    if docker is None:
        pytest.skip("docker CLI not on PATH")
    for args in (
        ["check", "config", "/w/prometheus.yml"],  # also checks alerts.yml (rule_files)
        ["test", "rules", "alerts.test.yml"],
    ):
        run = subprocess.run(
            [docker, "run", "--rm", "-v", f"{OBS}:/w:ro", "-v", f"{OBS}:/etc/prometheus:ro",
             "-w", "/w", "--entrypoint", "promtool", PROMETHEUS_IMAGE, *args],
            capture_output=True, text=True, timeout=300,
        )  # fmt: skip
        assert run.returncode == 0, run.stdout + run.stderr
