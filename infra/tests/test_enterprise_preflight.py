"""`make up-enterprise` preflight: refuse a dev profile or the dev/localhost TLS cert."""

import subprocess
from pathlib import Path

import pytest

COMPOSE = Path(__file__).parents[1] / "compose"
SCRIPT = COMPOSE / "enterprise-preflight.sh"


def make_cert(cert_dir: Path, cn: str) -> Path:
    cert_dir.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"]
        + ["-subj", f"/CN={cn}", "-addext", f"subjectAltName=DNS:{cn}"]
        + ["-keyout", str(cert_dir / "tls.key"), "-out", str(cert_dir / "tls.crt")],
        check=True,
        capture_output=True,
    )
    return cert_dir


DB_PASSWORDS = "POSTGRES_PASSWORD=owner-pw\nVTC_APP_DB_PASSWORD=app-pw\n"


def run(tmp_path: Path, env_file: str, **env: str) -> subprocess.CompletedProcess[str]:
    (tmp_path / ".env").write_text(DB_PASSWORDS + env_file)  # later lines win
    return subprocess.run(
        ["sh", str(SCRIPT), str(tmp_path / ".env")],
        env={"PATH": "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", **env},
        capture_output=True,
        text=True,
        check=False,
    )


@pytest.fixture
def corp_cert(tmp_path: Path) -> Path:
    return make_cert(tmp_path / "corp", "vtc.corp.internal")


@pytest.mark.parametrize("profile", ["enterprise_test", "production", '"production"'])
def test_accepts_enterprise_profile_and_internal_cert(
    tmp_path: Path, corp_cert: Path, profile: str
) -> None:
    result = run(tmp_path, f"APP_PROFILE={profile}\nTLS_CERT_DIR={corp_cert}\n")
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("line", ["APP_PROFILE=development", "APP_PROFILE=", ""])
def test_refuses_dev_or_missing_profile(tmp_path: Path, corp_cert: Path, line: str) -> None:
    result = run(tmp_path, f"{line}\nTLS_CERT_DIR={corp_cert}\n")
    assert result.returncode != 0
    assert "APP_PROFILE" in result.stderr


def test_shell_env_overrides_env_file_like_compose(tmp_path: Path, corp_cert: Path) -> None:
    env_file = f"APP_PROFILE=production\nTLS_CERT_DIR={corp_cert}\n"
    assert run(tmp_path, env_file, APP_PROFILE="development").returncode != 0


@pytest.mark.parametrize("cert_dir", ["./certs", "certs/", "{compose}/certs"])
def test_refuses_dev_cert_dir(tmp_path: Path, cert_dir: str) -> None:
    make_cert(tmp_path / "certs", "vtc.corp.internal")  # even a valid cert: that dir is dev-only
    env_file = f"APP_PROFILE=production\nTLS_CERT_DIR={cert_dir.format(compose=tmp_path)}\n"
    result = run(tmp_path, env_file, VTC_COMPOSE_DIR=str(tmp_path))
    assert result.returncode != 0
    assert "points at the dev cert" in result.stderr


def test_refuses_localhost_cert(tmp_path: Path) -> None:
    cert_dir = make_cert(tmp_path / "local", "localhost")
    result = run(tmp_path, f"APP_PROFILE=production\nTLS_CERT_DIR={cert_dir}\n")
    assert result.returncode != 0
    assert "localhost" in result.stderr


def test_refuses_missing_cert(tmp_path: Path) -> None:
    result = run(tmp_path, f"APP_PROFILE=production\nTLS_CERT_DIR={tmp_path / 'none'}\n")
    assert result.returncode != 0


@pytest.mark.parametrize(
    ("line", "message"),
    [
        ("VTC_APP_DB_PASSWORD=", "VTC_APP_DB_PASSWORD is not set"),
        ("VTC_APP_DB_PASSWORD=owner-pw", "must differ from POSTGRES_PASSWORD"),
    ],
)
def test_refuses_missing_or_owner_runtime_db_password(
    tmp_path: Path, corp_cert: Path, line: str, message: str
) -> None:
    result = run(tmp_path, f"APP_PROFILE=production\nTLS_CERT_DIR={corp_cert}\n{line}\n")
    assert result.returncode != 0
    assert message in result.stderr
    assert "owner-pw" not in result.stderr  # never echo secrets
