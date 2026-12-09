"""Proxy entrypoint renders ALLOWED_CIDRS / ALLOWED_HOSTS into nginx config, rejecting bad input."""

import subprocess
from pathlib import Path

SCRIPT = Path(__file__).parents[1] / "compose" / "proxy" / "40-vtc-allowlist.sh"


def run(tmp_path: Path, **env: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["sh", str(SCRIPT)],
        env={"VTC_PROXY_CONF_DIR": str(tmp_path), **env},
        capture_output=True,
        text=True,
        check=False,
    )


def test_renders_allow_list_then_deny_all(tmp_path: Path) -> None:
    result = run(tmp_path, ALLOWED_CIDRS="10.8.0.0/16, ::1/128", ALLOWED_HOSTS="localhost")
    assert result.returncode == 0, result.stderr
    assert (tmp_path / "vtc-allow.conf").read_text() == (
        "allow 10.8.0.0/16;\nallow ::1/128;\ndeny all;\n"
    )


def test_renders_server_names(tmp_path: Path) -> None:
    result = run(tmp_path, ALLOWED_CIDRS="10.0.0.0/8", ALLOWED_HOSTS="localhost,vtc.corp.internal")
    assert result.returncode == 0, result.stderr
    assert (tmp_path / "vtc-hosts.inc").read_text() == "server_name localhost vtc.corp.internal;\n"


def test_rejects_directive_injection_in_cidrs(tmp_path: Path) -> None:
    result = run(tmp_path, ALLOWED_CIDRS="10.0.0.0/8; allow all", ALLOWED_HOSTS="localhost")
    assert result.returncode != 0
    assert "ALLOWED_CIDRS" in result.stderr
    assert not (tmp_path / "vtc-allow.conf").exists()


def test_rejects_empty_cidrs(tmp_path: Path) -> None:
    result = run(tmp_path, ALLOWED_CIDRS=" , ", ALLOWED_HOSTS="localhost")
    assert result.returncode != 0
    assert not (tmp_path / "vtc-allow.conf").exists()


def test_rejects_bad_host(tmp_path: Path) -> None:
    result = run(tmp_path, ALLOWED_CIDRS="10.0.0.0/8", ALLOWED_HOSTS="localhost;evil")
    assert result.returncode != 0
    assert "ALLOWED_HOSTS" in result.stderr
