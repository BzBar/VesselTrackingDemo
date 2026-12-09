"""`vtc-local` (DL-02): the whole app in one process for a PC without Docker, Postgres or Redis.

SQLite file + in-memory Redis (vtc_api.local), the API with the built web app on 127.0.0.1, and the
worker running inside the API's event loop. Settings come from `.env.local` (secrets are generated
into it on first run), then built-in local defaults; real environment variables win over both.
"""

import asyncio
import os
import secrets
import tempfile
import threading
import time
import urllib.request
import webbrowser
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from cryptography.fernet import Fernet
from vtc_api.app import create_app
from vtc_api.net.safe_fetch import DEV_EGRESS, EgressSettings
from vtc_api.settings import Settings, load_settings

from vtc_worker.app import Worker
from vtc_worker.settings import WorkerSettings

ENV_FILE = Path(".env.local")
HOST, PORT = "127.0.0.1", 8000
REPO = Path(__file__).resolve().parents[4]  # source checkout: apps/worker/src/vtc_worker/local.py
# Hosts the server calls itself (basemap tiles are fetched by the browser, not here): aisstream.io
# and Microsoft's login (SIMS OAuth). Own hosts: EGRESS_ALLOWLIST_EXTRA / INTERNAL_ALLOWLIST.
# SIMS reports can be minutes old: the map ghosts a vessel after 15 min and drops it after 30.
LOCAL_STALE_AFTER_S, LOCAL_EXPIRE_AFTER_S = 900.0, 1800.0
LOCAL_EGRESS = "stream.aisstream.io,login.microsoftonline.com"


def data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / ".local" / "share")
    return Path(os.environ.get("VTC_DATA_DIR") or Path(base) / "VesselTracking")


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, _, value = line.partition("=")
            values[key.strip()] = value.strip().strip("\"'")
    return values


def ensure_secrets(path: Path = ENV_FILE) -> None:
    """First run: write random SESSION_SECRET / SECRETS_KEY to .env.local (never printed)."""
    existing = read_env_file(path) if path.exists() else {}
    fresh = {
        "SESSION_SECRET": secrets.token_hex(32),
        "SECRETS_KEY": Fernet.generate_key().decode(),
    }
    missing = {k: v for k, v in fresh.items() if k not in existing}
    if missing:
        with path.open("a", encoding="utf-8") as f:
            f.write("".join(f"{k}={v}\n" for k, v in missing.items()))


def apply_env(env: dict[str, str] | None = None) -> Path:
    """Fill os.environ: .env.local over the built-in defaults, real variables over both."""
    data = data_dir()
    data.mkdir(parents=True, exist_ok=True)
    port = os.environ.get("API_PORT", str(PORT))
    defaults = {
        "APP_PROFILE": "local",
        "AUTH_MODE": "none",
        "DATABASE_URL": f"sqlite+aiosqlite:///{(data / 'vtc.db').as_posix()}",
        "REDIS_URL": "fakeredis://local",
        "ALLOWED_ORIGINS": f"http://{HOST}:{port},http://localhost:{port}",
        "ALLOWED_HOSTS": f"{HOST},localhost",
        "FEATURE_SIMULATOR": "true",
        # No login: every tab shares the one "local" session, so the per-session socket cap (5)
        # would starve a user with a few tabs open (each start opens one) of live tracks.
        "WS_MAX_SOCKETS_PER_SESSION": "50",
        "EGRESS_ALLOWLIST": f"{DEV_EGRESS},{LOCAL_EGRESS}",
        "WEB_DIST_DIR": str(REPO / "apps" / "web" / "dist"),
    }
    file_values = env if env is not None else (read_env_file(ENV_FILE) if ENV_FILE.exists() else {})
    extra = os.environ.get("EGRESS_ALLOWLIST_EXTRA") or file_values.get("EGRESS_ALLOWLIST_EXTRA")
    if extra:  # on top of the defaults, so a user adds their own host without repeating them
        defaults["EGRESS_ALLOWLIST"] += f",{extra}"
    for key, value in (defaults | file_values).items():
        os.environ.setdefault(key, value)
    return data


@asynccontextmanager
async def worker_in_process(settings: Settings) -> AsyncIterator[None]:
    """The worker on the API's event loop; it shares the in-memory Redis through the same URL."""
    worker_settings = WorkerSettings(
        database_url=settings.database_url,
        redis_url=settings.redis_url,
        app_profile=settings.app_profile,
        feature_simulator=settings.feature_simulator,
        fusion_stale_after_s=LOCAL_STALE_AFTER_S,
        fusion_expire_after_s=LOCAL_EXPIRE_AFTER_S,
        worker_metrics_port=0,
        worker_heartbeat_file=Path(tempfile.gettempdir()) / "vtc-local-worker.heartbeat",
    )
    stop = asyncio.Event()
    task = asyncio.create_task(Worker(worker_settings, EgressSettings()).run(stop))
    try:
        yield
    finally:
        stop.set()
        await task


def open_browser_when_healthy(url: str) -> None:
    def wait() -> None:
        for _ in range(120):
            try:
                with urllib.request.urlopen(f"{url}/healthz", timeout=1):  # noqa: S310 - fixed http URL
                    webbrowser.open(url)
                    return
            except OSError:
                time.sleep(0.5)

    threading.Thread(target=wait, daemon=True).start()


def main() -> None:
    ensure_secrets()
    data = apply_env()
    settings = load_settings()
    if not settings.web_dist_dir or not (settings.web_dist_dir / "index.html").exists():
        raise SystemExit("The web app is not built: run `corepack pnpm --filter @vtc/web build`.")
    app = create_app(settings, services=[lambda: worker_in_process(settings)])
    url = f"http://{HOST}:{settings.api_port}"
    print(f"Vessel tracking on {url}  (data: {data})  Ctrl+C stops it.", flush=True)
    if not os.environ.get("VTC_NO_BROWSER"):
        open_browser_when_healthy(url)
    uvicorn.run(app, host=HOST, port=settings.api_port, log_config=None)


if __name__ == "__main__":
    main()
