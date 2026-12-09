import pytest
from vtc_worker.settings import load_settings

DB = "postgresql+asyncpg://vtc_app:pw-s3cret@postgres:5432/vtc"


@pytest.fixture(autouse=True)
def env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DATABASE_URL", DB)
    monkeypatch.setenv("REDIS_URL", "redis://redis:6379/0")
    monkeypatch.delenv("EGRESS_ALLOWLIST", raising=False)


def test_valid_env_loads() -> None:
    settings, egress = load_settings()
    assert settings.database_url.get_secret_value() == DB
    assert settings.worker_reconcile_interval_s == 30
    assert egress.egress_allowlist


@pytest.mark.parametrize(
    ("name", "value", "message"),
    [
        ("DATABASE_URL", "postgresql://vtc_app:pw-s3cret@pg/vtc", "DATABASE_URL: Value error"),
        ("REDIS_URL", "http://u:pw-s3cret@redis", "REDIS_URL: Value error"),
        ("WORKER_RECONCILE_INTERVAL_S", "0", "WORKER_RECONCILE_INTERVAL_S:"),
        ("EGRESS_ALLOWLIST", "*", "EGRESS_ALLOWLIST:"),
        ("TRAIL_MINUTES", "31", "TRAIL_MINUTES:"),  # NFR-6
        ("FUSION_EXPIRE_AFTER_S", "60", "greater than FUSION_STALE_AFTER_S"),
    ],
)
def test_invalid_env_exits_naming_the_field_never_the_value(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str, message: str
) -> None:
    monkeypatch.setenv(name, value)
    with pytest.raises(SystemExit) as exc:
        load_settings()
    text = str(exc.value)
    assert message in text
    assert "s3cret" not in text


def test_missing_database_url_exits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL")
    with pytest.raises(SystemExit, match="DATABASE_URL: Field required"):
        load_settings()


@pytest.mark.parametrize(
    ("profile", "allowed"),
    [("development", True), ("enterprise_test", True), ("production", False)],
)
def test_simulator_refused_in_production_like_the_api(
    monkeypatch: pytest.MonkeyPatch, profile: str, allowed: bool
) -> None:
    monkeypatch.setenv("APP_PROFILE", profile)
    monkeypatch.setenv("FEATURE_SIMULATOR", "true")
    if allowed:
        assert load_settings()[0].feature_simulator
    else:
        with pytest.raises(SystemExit, match="FEATURE_SIMULATOR must be false"):
            load_settings()


def test_simulator_off_by_default() -> None:
    assert not load_settings()[0].feature_simulator
