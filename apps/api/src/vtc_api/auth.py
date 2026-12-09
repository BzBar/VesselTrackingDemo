"""Login, Redis sessions, CSRF and login throttling (SPEC §5.7; replaces legacy G1/G2/G7).

Session: opaque 256-bit id in the HttpOnly `vtc_session` cookie; Redis stores it under its
SHA-256 with user id, created and last-seen only. Status and roles are read from the DB on every
request, so disabling a user or removing a role takes effect immediately. Idle and absolute
timeouts are checked on every request; the Redis TTL only garbage-collects.

CSRF is enforced for every non-safe request by CsrfMiddleware (app.py), deny by default.

CSRF: double-submit. `vtc_csrf` (readable by JS) must equal the `X-CSRF-Token` header on every
state-changing request. After login the token is an HMAC of the session id with SESSION_SECRET,
so a cookie planted by a sibling subdomain cannot match it. Login itself uses a pre-session
token from GET /auth/csrf: a cross-site page can neither read the cookie nor send the custom
header (CORS allowlist), which covers login CSRF without relying on the Origin header.
"""

import asyncio
import hashlib
import hmac
import json
import secrets
import time
import uuid
from datetime import UTC, datetime
from functools import cache
from typing import Annotated, Any, Protocol

import structlog
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from redis.asyncio import Redis
from sqlalchemy import Select, Text, TypeDecorator, func, select
from sqlalchemy.engine import Dialect
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.expression import ColumnElement, FunctionElement
from starlette.exceptions import HTTPException
from starlette.requests import HTTPConnection

from vtc_api.audit import audit
from vtc_api.db import get_db
from vtc_api.db.models import Locale, Role, User, UserRole
from vtc_api.passwords import MAX_LENGTH, hasher
from vtc_api.settings import Settings

SESSION_COOKIE = "vtc_session"
CSRF_COOKIE = "vtc_csrf"
CSRF_HEADER = "X-CSRF-Token"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
INVALID_LOGIN = "Invalid email or password"  # same for unknown, wrong, disabled: no enumeration

log = structlog.get_logger("vtc_api.auth")
router = APIRouter(prefix="/auth", tags=["auth"])
Db = Annotated[AsyncSession, Depends(get_db)]


def now() -> float:
    """Wall clock for session timeouts (tests move it)."""
    return time.time()


class AuthProvider(Protocol):
    """Checks credentials and returns the active user, or None. OIDC (T-401) adds another."""

    async def authenticate(self, db: AsyncSession, email: str, password: str) -> User | None: ...


@cache
def dummy_hash() -> str:
    return hasher.hash(secrets.token_urlsafe(16))


def verify(digest: str, password: str) -> bool:
    try:
        return hasher.verify(digest, password)
    except (VerificationError, InvalidHashError):
        return False


class LocalAuthProvider:
    async def authenticate(self, db: AsyncSession, email: str, password: str) -> User | None:
        user = await db.scalar(
            select(User).where(func.lower(User.email) == email, User.auth_provider == "local")
        )
        digest = user.password_hash if user and user.password_hash else None
        # Unknown users verify against a dummy hash: both paths cost one argon2id run.
        ok = await asyncio.to_thread(verify, digest or dummy_hash(), password)
        if not ok or user is None or digest is None or user.status != "active":
            return None
        if hasher.check_needs_rehash(digest):
            user.password_hash = await asyncio.to_thread(hasher.hash, password)
        return user


def state(request: HTTPConnection) -> tuple[Settings, Redis]:
    return request.app.state.settings, request.app.state.redis


def session_key(session_id: str) -> str:
    # Hashed: a Redis dump or MONITOR does not hand out live cookies.
    return "vtc:session:" + hashlib.sha256(session_id.encode()).hexdigest()


async def save_session(
    redis: Redis, s: Settings, sid: str, data: dict[str, Any], *, refresh: bool = False
) -> bool:
    """Write the session; a refresh (XX) never recreates one deleted meanwhile (logout)."""
    ends = data["created"] + s.session_absolute_hours * 3600
    ttl = min(s.session_idle_minutes * 60, ends - data["last_seen"])
    key, value, ex = session_key(sid), json.dumps(data), max(1, int(ttl))
    return bool(await redis.set(key, value, ex=ex, xx=refresh, nx=not refresh))


async def load_session(
    request: HTTPConnection, *, refresh: bool = True
) -> tuple[str, dict[str, Any]] | None:
    """Valid session for the request cookie, with last-seen refreshed (unless `refresh` is
    False: background re-checks such as WebSocket revalidation are not activity); else None."""
    settings, redis = state(request)
    sid = request.cookies.get(SESSION_COOKIE)
    raw = await redis.get(session_key(sid)) if sid else None
    if sid is None or raw is None:
        return None
    data: dict[str, Any] = json.loads(raw)
    t = now()
    if (
        t - data["last_seen"] > settings.session_idle_minutes * 60
        or t - data["created"] > settings.session_absolute_hours * 3600
    ):
        await redis.delete(session_key(sid))
        return None
    if not refresh:
        return sid, data
    data["last_seen"] = t
    if not await save_session(redis, settings, sid, data, refresh=True):
        return None
    return sid, data


def csrf_for(settings: Settings, sid: str) -> str:
    secret = settings.session_secret.get_secret_value().encode()
    return hmac.new(secret, b"csrf:" + sid.encode(), hashlib.sha256).hexdigest()


CSRF_ERROR = "CSRF token missing or invalid"


def csrf_valid(request: Request, expected: str | None) -> bool:
    header = request.headers.get(CSRF_HEADER, "").encode()
    cookie = request.cookies.get(CSRF_COOKIE, "").encode()
    ok = bool(header) and hmac.compare_digest(header, cookie)
    if expected is not None:
        ok = ok and hmac.compare_digest(header, expected.encode())
    return ok


def check_csrf(request: Request, expected: str | None) -> None:
    if not csrf_valid(request, expected):
        raise HTTPException(403, CSRF_ERROR)


def user_sessions_key(user_id: uuid.UUID) -> str:
    return f"vtc:user_sessions:{user_id}"


async def kill_sessions(redis: Redis, user_id: uuid.UUID) -> None:
    """Delete every session of the user (disable, T-104)."""
    key = user_sessions_key(user_id)
    await redis.delete(*await redis.smembers(key), key)


def set_cookie(request: Request, response: Response, name: str, value: str) -> None:
    settings, _ = state(request)
    response.set_cookie(
        name,
        value,
        path="/",
        httponly=name == SESSION_COOKIE,
        secure=settings.secure_cookies or request.url.scheme == "https",
        samesite="lax",
    )


class Me(BaseModel):
    id: uuid.UUID
    email: str
    display_name: str
    roles: list[str]
    locale: Locale | None = None  # None: not chosen, the web app falls back (FR-11)


class MeOut(Me):
    permissions: list[str]  # effective, from rbac.ROLE_PERMISSIONS: the UI never copies the matrix


class CurrentUser(Me):
    session_id: str


class KeyList(TypeDecorator[list[str]]):
    """Sorted, NULL-free keys: a list from PostgreSQL, a JSON string from SQLite."""

    impl = Text
    cache_ok = True

    def process_result_value(self, value: Any, dialect: Dialect) -> list[str]:
        keys = json.loads(value) if isinstance(value, str) else value
        return sorted(k for k in keys or [] if k is not None)


class sorted_keys(FunctionElement[list[str]]):  # noqa: N801 - reads like func.x
    """array_agg(key ORDER BY key) without NULLs (an outer join with no match)."""

    type = KeyList()
    inherit_cache = True


@compiles(sorted_keys)
def _pg_sorted_keys(element: sorted_keys, compiler: Any, **kw: Any) -> str:
    key = compiler.process(element.clauses, **kw)
    return f"array_remove(array_agg({key} ORDER BY {key}), NULL)"


@compiles(sorted_keys, "sqlite")
def _sqlite_sorted_keys(element: sorted_keys, compiler: Any, **kw: Any) -> str:
    return f"json_group_array({compiler.process(element.clauses, **kw)})"


def users_with_roles() -> Select[User, list[str]]:
    """Users with their sorted role keys, in one query."""
    keys: ColumnElement[list[str]] = sorted_keys(Role.key)
    return (
        select(User, keys)
        .outerjoin(UserRole, UserRole.user_id == User.id)
        .outerjoin(Role, Role.id == UserRole.role_id)
        .group_by(User.id)
    )


def session_mode(request: HTTPConnection) -> None:
    """Login, logout and CSRF tokens exist only with AUTH_MODE=session."""
    if state(request)[0].auth_mode == "none":
        raise HTTPException(404, "Not found")


def public() -> None:
    """Access marker for routes that need no session (rbac.check_routes)."""


async def current_user(request: HTTPConnection, db: Db) -> CurrentUser:
    """Signed-in user; status and roles come from the DB on every request (or WebSocket check)."""
    return await signed_in(request, db)


LOCAL_EMAIL = "local@localhost"


async def local_user(request: HTTPConnection, db: AsyncSession) -> CurrentUser:
    """AUTH_MODE=none: the one real `local` system_admin row (no password, cannot log in), created
    on first use. A real row, not a made-up id: bookmarks.owner_id and audit joins need it."""
    stmt = users_with_roles().where(func.lower(User.email) == LOCAL_EMAIL)
    row = (await db.execute(stmt)).one_or_none()
    if row is None:
        role_id = await db.scalar(select(Role.id).where(Role.key == "system_admin"))
        user = User(email=LOCAL_EMAIL, display_name="local")
        db.add(user)
        try:
            await db.flush()
            db.add(UserRole(user_id=user.id, role_id=role_id))
            await db.commit()
        except IntegrityError:  # a parallel first request created it
            await db.rollback()
        row = (await db.execute(stmt)).one()
    user, roles = row
    request.state.user_id = user.id  # audit actor
    return CurrentUser(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        roles=roles,
        locale=user.locale,
        session_id="local",
    )


async def signed_in(
    request: HTTPConnection, db: AsyncSession, *, refresh: bool = True
) -> CurrentUser:
    """current_user without FastAPI: `refresh=False` leaves the idle timer alone (WebSocket)."""
    if state(request)[0].auth_mode == "none":
        return await local_user(request, db)
    loaded = await load_session(request, refresh=refresh)
    if loaded is None:
        raise HTTPException(401, "Not authenticated")
    sid, data = loaded
    row = (
        await db.execute(users_with_roles().where(User.id == uuid.UUID(data["user_id"])))
    ).one_or_none()
    if row is None or row[0].status != "active":
        await state(request)[1].delete(session_key(sid))
        raise HTTPException(401, "Not authenticated")
    user, roles = row
    request.state.user_id = user.id  # audit actor
    return CurrentUser(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        roles=roles,
        locale=user.locale,
        session_id=sid,
    )


class LoginBody(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=MAX_LENGTH)


# Reserve an attempt atomically BEFORE argon2, so parallel guesses cannot all pass a check
# made earlier. KEYS: ip counter, account counter, lock. ARGV: window s, ip max, account max,
# lockout s. Returns seconds to wait (refused) or 0 (go ahead). The Nth attempt still runs
# but sets the lock, so at most N guesses per account reach verification.
RESERVE_ATTEMPT = """
local lock = redis.call('TTL', KEYS[3])
if lock > 0 then return lock end
local ip = redis.call('INCR', KEYS[1])
if ip == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
if ip > tonumber(ARGV[2]) then return math.max(redis.call('TTL', KEYS[1]), 1) end
local n = redis.call('INCR', KEYS[2])
if n == 1 then redis.call('EXPIRE', KEYS[2], ARGV[1]) end
if n >= tonumber(ARGV[3]) then
  redis.call('SET', KEYS[3], '1', 'EX', ARGV[4])
  redis.call('DEL', KEYS[2])
end
return 0
"""
# Success gives the IP its attempt back (only if the window still exists: no TTL-less key).
REFUND_IP = "if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('DECR', KEYS[1]) end"


async def reserve_attempt(
    redis: Redis, settings: Settings, ip_key: str, account_key: str, lock_key: str
) -> int:
    """Seconds until this IP/account may try again; 0 = attempt reserved, go ahead."""
    args = (
        settings.login_window_minutes * 60,
        settings.login_ip_max_failures,
        settings.lockout_max_failures,
        settings.lockout_minutes * 60,
    )
    return int(await redis.eval(RESERVE_ATTEMPT, 3, ip_key, account_key, lock_key, *args))


@router.get("/csrf", dependencies=[Depends(public), Depends(session_mode)])
async def csrf(request: Request, response: Response) -> dict[str, str]:
    """Token for the next state-changing request (pre-session for login)."""
    settings, _ = state(request)
    loaded = await load_session(request)
    token = csrf_for(settings, loaded[0]) if loaded else secrets.token_urlsafe(32)
    set_cookie(request, response, CSRF_COOKIE, token)
    response.headers["Cache-Control"] = "no-store"
    return {"csrf_token": token}


@router.post("/login", dependencies=[Depends(public), Depends(session_mode)])
async def login(body: LoginBody, request: Request, response: Response, db: Db) -> Me:
    check_csrf(request, None)
    settings, redis = state(request)
    email = body.email.strip().lower()
    ip = request.client.host if request.client else "unknown"  # proxy overwrites XFF (T-103)
    ip_key, account_key = f"vtc:login:fail:ip:{ip}", f"vtc:login:fail:account:{email}"
    lock_key = f"vtc:login:lock:{email}"
    wait = await reserve_attempt(redis, settings, ip_key, account_key, lock_key)
    if wait:
        raise HTTPException(429, "Too many login attempts", headers={"Retry-After": str(wait)})

    provider: AuthProvider = LocalAuthProvider()
    user = await provider.authenticate(db, email, body.password)
    if user is None:
        # Targeted account id (no email in audit rows); the actor stays unknown.
        target = await db.scalar(select(User.id).where(func.lower(User.email) == email))
        locked = await redis.exists(lock_key)  # this failure used the last allowed attempt
        await audit(db, request, "login_locked" if locked else "login_failed", "user", target)
        await db.commit()
        log.info("login_failed", ip=ip)
        raise HTTPException(401, INVALID_LOGIN)

    await redis.delete(account_key, lock_key)  # a correct Nth guess must not stay locked
    await redis.eval(REFUND_IP, 1, ip_key)
    roles = list(
        await db.scalars(
            select(Role.key)
            .join(UserRole, UserRole.role_id == Role.id)
            .where(UserRole.user_id == user.id)
            .order_by(Role.key)
        )
    )
    user.last_login_at = datetime.now(UTC)
    me = Me(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        roles=roles,
        locale=user.locale,
    )
    request.state.user_id = user.id
    await audit(db, request, "login_succeeded", "user", user.id)
    await db.commit()

    if old := request.cookies.get(SESSION_COOKIE):  # rotate: never reuse a pre-login id
        await redis.delete(session_key(old))
    sid, t = secrets.token_urlsafe(32), now()
    data = {"user_id": str(me.id), "created": t, "last_seen": t}
    await save_session(redis, settings, sid, data)
    sessions = user_sessions_key(me.id)  # index for kill_sessions; stale members are harmless
    await redis.sadd(sessions, session_key(sid))
    await redis.expire(sessions, settings.session_absolute_hours * 3600)
    set_cookie(request, response, SESSION_COOKIE, sid)
    set_cookie(request, response, CSRF_COOKIE, csrf_for(settings, sid))
    response.headers["Cache-Control"] = "no-store"
    log.info("login_succeeded", user_id=str(me.id), ip=ip)
    return me


@router.post("/logout", status_code=204, dependencies=[Depends(session_mode)])
async def logout(
    request: Request,
    response: Response,
    db: Db,
    user: Annotated[CurrentUser, Depends(current_user)],
) -> None:
    _, redis = state(request)
    # Session first: logging out must work even when the audit write fails (500, still out).
    await redis.delete(session_key(user.session_id))
    for name in (SESSION_COOKIE, CSRF_COOKIE):
        response.delete_cookie(name, path="/")
    await audit(db, request, "logout", "user", user.id)
    await db.commit()


@router.get("/me")
async def me(response: Response, user: Annotated[CurrentUser, Depends(current_user)]) -> MeOut:
    from vtc_api.rbac import permissions_of  # rbac imports this module

    response.headers["Cache-Control"] = "no-store"
    permissions = sorted(p.value for p in permissions_of(user.roles))
    return MeOut(**user.model_dump(exclude={"session_id"}), permissions=permissions)


class Preferences(BaseModel):
    model_config = ConfigDict(extra="forbid")
    locale: Locale


@router.patch("/me/preferences")
async def update_preferences(
    body: Preferences,
    request: Request,
    db: Db,
    user: Annotated[CurrentUser, Depends(current_user)],
) -> Preferences:
    """The signed-in user's own UI preferences (FR-11); CSRF via CsrfMiddleware."""
    row = await db.get(User, user.id)
    assert row is not None  # current_user just loaded it
    before = {"locale": row.locale}
    row.locale = body.locale
    await audit(
        db, request, "preferences_updated", "user", user.id, before=before, after=body.model_dump()
    )
    await db.commit()
    return body
