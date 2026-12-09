"""FastAPI app factory (SPEC §5.3): health probes, JSON logs, HTTP hardening, uniform errors."""

import asyncio
import contextlib
import functools
import re
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from http import HTTPStatus
from importlib.metadata import version
from pathlib import Path

import structlog
from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from prometheus_client import make_asgi_app
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from vtc_api import (
    alerts,
    audit_view,
    auth,
    base_stations,
    basemaps,
    bookmarks,
    fleets,
    geofences,
    gis,
    layers,
    rbac,
    sources,
    tracks,
    users,
    vessel_types,
    weather,
)
from vtc_api.audit import audit
from vtc_api.db.seed import replace_carto_defaults, seed
from vtc_api.local import init_schema, make_engine, make_redis
from vtc_api.net.safe_fetch import EgressSettings, safe_fetch
from vtc_api.net.upstream import UpstreamError
from vtc_api.settings import SQLITE_SCHEME, Settings
from vtc_api.telemetry import setup_tracing

Probe = Callable[[], Awaitable[None]]

MAX_BODY_BYTES = 2 * 1024 * 1024  # matches the proxy client_max_body_size
TOO_LARGE = "Request body too large"
PROBE_TIMEOUT_S = 2.0
REQUEST_ID = re.compile(r"[A-Za-z0-9._-]{1,128}")
DOCS_PATH = "/api/docs"
API_CSP = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
# Swagger UI (dev/test only) loads its bundle from jsdelivr and boots with an inline script.
DOCS_CSP = (
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
    "style-src 'self' https://cdn.jsdelivr.net; img-src 'self' data: https://fastapi.tiangolo.com; "
    "frame-ancestors 'none'"
)
# The built web app (profile local, same origin as the API): inline styles, tiles and the map's
# workers need these; the API keeps the strict policy above.
WEB_CSP = (
    "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self' 'unsafe-inline'; "
    "font-src 'self' data:; connect-src 'self' https: ws://127.0.0.1:{port} ws://localhost:{port}; "
    "worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'"
)
NOT_WEB = ("/api", "/healthz", "/readyz", "/metrics")
SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
}
HSTS = "max-age=63072000; includeSubDomains"
# Stable codes where HTTPStatus phrases differ across Python versions (413) or say too little.
# Pre-session login checks the (unbound) CSRF pair itself; a session cookie may be stale there.
CSRF_EXEMPT = frozenset({"/api/v1/auth/login"})
ERROR_CODES = {413: "payload_too_large", 422: "validation_error", 500: "internal_error"}

log = structlog.get_logger("vtc_api")
api_v1 = APIRouter(prefix="/api/v1")
api_v1.include_router(auth.router)
api_v1.include_router(users.router)
api_v1.include_router(audit_view.router)
api_v1.include_router(weather.router)
api_v1.include_router(gis.router)
api_v1.include_router(sources.router)
api_v1.include_router(geofences.router)
api_v1.include_router(bookmarks.router)
api_v1.include_router(layers.router)
api_v1.include_router(basemaps.router)
api_v1.include_router(fleets.router)
api_v1.include_router(vessel_types.router)
api_v1.include_router(base_stations.router)
api_v1.include_router(tracks.router)
api_v1.include_router(alerts.router)
api_v1.include_router(tracks.ws_router)


def configure_logging() -> None:
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            structlog.processors.format_exc_info,
            structlog.processors.JSONRenderer(),
        ],
        logger_factory=structlog.PrintLoggerFactory(),
        cache_logger_on_first_use=True,
    )


def error_response(
    status: int, message: str, headers: Mapping[str, str] | None = None, code: str | None = None
) -> JSONResponse:
    code = code or ERROR_CODES.get(status) or HTTPStatus(status).phrase.lower().replace(" ", "_")
    request_id = structlog.contextvars.get_contextvars().get("request_id")
    body = {"error": {"code": code, "message": message, "request_id": request_id}}
    return JSONResponse(body, status_code=status, headers=headers)


class HardeningMiddleware:
    """Request id + access log, body size limit, security headers, 500 without stack traces."""

    def __init__(self, app: ASGIApp, hsts: bool, web_csp: str | None = None) -> None:
        self.app = app
        self.web_csp = web_csp
        self.headers = SECURITY_HEADERS | ({"Strict-Transport-Security": HSTS} if hsts else {})

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        incoming = headers.get("x-request-id", "")
        request_id = incoming if REQUEST_ID.fullmatch(incoming) else uuid.uuid4().hex
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(request_id=request_id)
        csp = DOCS_CSP if scope["path"] == DOCS_PATH else API_CSP
        if self.web_csp and not scope["path"].startswith(NOT_WEB):
            csp = self.web_csp
        status = 500
        started = False
        received = 0

        async def send_hardened(message: Message) -> None:
            nonlocal status, started
            if message["type"] == "http.response.start":
                started, status = True, message["status"]
                out = MutableHeaders(scope=message)
                out["X-Request-ID"] = request_id
                out["Content-Security-Policy"] = csp
                for name, value in self.headers.items():
                    out[name] = value
            await send(message)

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > MAX_BODY_BYTES:  # chunked bodies have no Content-Length
                    raise HTTPException(413, TOO_LARGE)
            return message

        start = time.perf_counter()
        try:
            length = headers.get("content-length", "")
            if length.isdigit() and int(length) > MAX_BODY_BYTES:
                await error_response(413, TOO_LARGE)(scope, receive, send_hardened)
            else:
                await self.app(scope, limited_receive, send_hardened)
        except Exception:
            log.exception("unhandled_error")
            if started:
                raise
            await error_response(500, "Internal server error")(scope, receive, send_hardened)
        finally:
            log.info(
                "request",
                method=scope["method"],
                path=scope["path"],
                status=status,
                duration_ms=round((time.perf_counter() - start) * 1000, 1),
            )


class MetricsMiddleware:
    """GET /metrics for Prometheus (T-402). Outermost, so TrustedHost is skipped: the scraper
    sends Host fastapi:8000. Internal only: the proxy returns 404 for /metrics (proxy/default.conf)
    and fastapi publishes no port."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.metrics = make_asgi_app()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["path"] == "/metrics":
            await self.metrics(scope, receive, send)
        else:
            await self.app(scope, receive, send)


class SpaMiddleware:
    """Profile local: serve the built web app (`root`) for GET/HEAD outside the API, with
    index.html as the fallback for client-side routes. Not a Mount: rbac.check_routes refuses
    any non-API route that could shadow /api/v1."""

    def __init__(self, app: ASGIApp, root: Path) -> None:
        self.app = app
        self.root = root.resolve()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] == "http"
            and scope["method"] in ("GET", "HEAD")
            and not scope["path"].startswith(NOT_WEB)
        ):
            wanted = (self.root / scope["path"].lstrip("/")).resolve()
            ok = wanted.is_file() and wanted.is_relative_to(self.root)  # no ../ escapes
            await FileResponse(wanted if ok else self.root / "index.html")(scope, receive, send)
            return
        await self.app(scope, receive, send)


class CsrfMiddleware:
    """Deny by default: every non-safe request needs the double-submit CSRF pair, bound to the
    session when a session cookie is sent. CSRF_EXEMPT paths skip it and check it themselves."""

    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        self.settings = settings

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] == "http"
            and scope["method"] not in auth.SAFE_METHODS
            and scope["path"] not in CSRF_EXEMPT
        ):
            request = Request(scope)
            sid = request.cookies.get(auth.SESSION_COOKIE)
            if self.settings.auth_mode == "none":
                # No tokens without a session: a browser still sends Origin on cross-site POSTs.
                origin = request.headers.get("origin")
                if origin is not None and origin not in self.settings.allowed_origins:
                    await error_response(403, auth.CSRF_ERROR)(scope, receive, send)
                    return
            elif not auth.csrf_valid(request, auth.csrf_for(self.settings, sid) if sid else None):
                await error_response(403, auth.CSRF_ERROR)(scope, receive, send)
                return
        await self.app(scope, receive, send)


class AuditMiddleware:
    """Safety net (vtc_api.audit): a mutating /api/v1 request by a signed-in user whose handler
    wrote no audit row gets a generic one (method, route template, status).

    Signed-in actors only: anonymous requests change nothing (login audits itself) and would
    let anyone flood the table. Runs after the response, so a failure here is logged, not
    returned: routes that change data call `audit()` in their own transaction."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] in auth.SAFE_METHODS
            or not scope["path"].startswith(rbac.API_PREFIX)
        ):
            await self.app(scope, receive, send)
            return
        status = 500

        async def send_status(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, send_status)
        finally:
            state, route = scope.get("state", {}), scope.get("route")
            if state.get("user_id") and not state.get("audited") and route is not None:
                await self.write(Request(scope), route, status)

    async def write(self, request: Request, route: object, status: int) -> None:
        template = request.app.state.route_paths.get(id(route), "?")
        try:
            async with request.app.state.db() as db:
                after = {"method": request.method, "status": status}
                await audit(db, request, "http_request", template, after=after)
                await db.commit()
        except Exception:
            log.exception("audit_write_failed", route=template, status=status)


def create_app(
    settings: Settings,
    probes: Mapping[str, Probe] | None = None,
    services: Sequence[Callable[[], AbstractAsyncContextManager[None]]] = (),
) -> FastAPI:
    """Build the API. `probes` overrides the PostgreSQL/Redis readiness checks (tests).
    `services` run for the app's lifetime once the database is ready (profile local: the worker)."""
    configure_logging()
    # Neither connects until first use, so tests with stub probes need no live services.
    db_url = settings.database_url.get_secret_value()
    engine = make_engine(db_url, pool_pre_ping=True)
    redis = make_redis(settings.redis_url.get_secret_value(), decode_responses=True)

    async def postgres() -> None:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))

    async def redis_ping() -> None:
        await redis.ping()

    checks_to_run = {"postgres": postgres, "redis": redis_ping} if probes is None else probes

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        rbac.check_routes(app.routes)  # deny by default: refuse to start with an unmarked route
        # Full templates for AuditMiddleware: scope["route"] of an included route lacks the prefix.
        app.state.route_paths = {id(r.original_route): r.path for r in rbac.api_routes(app.routes)}
        if db_url.startswith(SQLITE_SCHEME) and await init_schema(engine):
            await seed(db_url)  # first start of this SQLite file: reference data (DL-02)
        elif db_url.startswith(SQLITE_SCHEME):
            await replace_carto_defaults(db_url)
        hub = asyncio.create_task(app.state.hub.run())
        async with contextlib.AsyncExitStack() as stack:
            for service in services:
                await stack.enter_async_context(service())
            yield
        hub.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await hub
        await app.state.hub.aclose()
        await engine.dispose()
        await redis.aclose()

    docs = settings.docs
    app = FastAPI(
        title="VTC API",
        docs_url=DOCS_PATH if docs else None,
        openapi_url="/api/openapi.json" if docs else None,
        redoc_url=None,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.redis = redis
    app.state.db = async_sessionmaker(engine, expire_on_commit=False)
    # One tracks.delta + alerts.new subscriber per process (T-207, T-208), own Redis client.
    app.state.hub = tracks.Hub(settings.redis_url.get_secret_value())
    app.state.egress = EgressSettings()  # INTERNAL_ALLOWLIST also gates http config URLs
    app.state.fetch = functools.partial(safe_fetch, settings=app.state.egress)  # tests swap it

    @app.exception_handler(HTTPException)
    async def http_error(_: Request, exc: HTTPException) -> JSONResponse:
        return error_response(exc.status_code, str(exc.detail), headers=exc.headers)

    @app.exception_handler(UpstreamError)
    async def upstream_error(_: Request, exc: UpstreamError) -> JSONResponse:
        return error_response(exc.status, exc.message, code=exc.code)

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
        message = "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors())
        return error_response(422, message)

    @app.get("/healthz", include_in_schema=False)
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    async def check(name: str, probe: Probe) -> str:
        try:
            async with asyncio.timeout(PROBE_TIMEOUT_S):
                await probe()
        except Exception:
            log.warning("readiness_probe_failed", dependency=name, exc_info=True)
            return "down"
        return "ok"

    @app.get("/readyz", include_in_schema=False)
    async def readyz() -> JSONResponse:
        names = list(checks_to_run)
        results = await asyncio.gather(*(check(n, checks_to_run[n]) for n in names))
        checks = dict(zip(names, results, strict=True))
        ready = all(r == "ok" for r in results)
        body = {"status": "ok" if ready else "unavailable", "checks": checks}
        return JSONResponse(body, status_code=200 if ready else 503)

    @app.get("/api/v1/config/public", dependencies=[Depends(auth.public)])
    async def public_config() -> JSONResponse:
        """Runtime config for the web app at boot (SPEC §5.10). Public: no secrets or URLs."""
        body = {
            "profile": settings.app_profile,
            "authMode": settings.auth_mode,
            "features": {"simulator": settings.feature_simulator},
            "version": settings.app_version or version("vtc-api"),
        }
        return JSONResponse(body, headers={"Cache-Control": "public, max-age=60"})

    app.include_router(api_v1)
    app.add_middleware(AuditMiddleware)  # inside CSRF: rejected forgeries never reach a route
    app.add_middleware(CsrfMiddleware, settings=settings)
    if settings.web_dist_dir:
        app.add_middleware(SpaMiddleware, root=settings.web_dist_dir)
    # Added last = outermost: hardening wraps host/CORS rejections too.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Content-Type", "Authorization", "X-Request-ID", auth.CSRF_HEADER],
        expose_headers=["X-Request-ID"],
    )
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_hosts)
    web_csp = WEB_CSP.format(port=settings.api_port) if settings.web_dist_dir else None
    app.add_middleware(HardeningMiddleware, hsts=settings.hsts, web_csp=web_csp)
    app.add_middleware(MetricsMiddleware)
    setup_tracing("vtc-api", engine, app)
    return app
