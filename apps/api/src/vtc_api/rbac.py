"""Permission matrix (SPEC §5.7) and deny-by-default route access.

Every /api/v1 route must declare its access with exactly one kind of dependency:
`Depends(require(Permission.X))` (`require_ws` for WebSockets), `Depends(current_user)` (any
signed-in user, e.g. /auth/me), or `Depends(public)` (no session).
`check_routes` runs at startup and refuses to boot otherwise.
"""

from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Annotated

from fastapi import Depends, WebSocket, WebSocketException
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, APIWebSocketRoute, RouteContext, iter_route_contexts
from starlette.exceptions import HTTPException
from starlette.routing import BaseRoute

from vtc_api.auth import CurrentUser, current_user, public, signed_in

API_PREFIX = "/api/v1"


class Permission(StrEnum):
    MAP_VIEW = "map:view"  # map, tracks, weather
    ALERTS_VIEW = "alerts:view"
    ALERTS_HANDLE = "alerts:handle"  # acknowledge / resolve
    BOOKMARKS_PERSONAL = "bookmarks:personal"
    BOOKMARKS_SHARED = "bookmarks:shared"
    GEOFENCES_MANAGE = "geofences:manage"
    GIS_MANAGE = "gis:manage"  # GIS layers, basemaps, ArcGIS
    DATA_SOURCES_MANAGE = "data_sources:manage"
    USERS_MANAGE = "users:manage"  # users and roles
    AUDIT_VIEW = "audit:view"


P = Permission
_VIEWER = frozenset({P.MAP_VIEW, P.ALERTS_VIEW, P.BOOKMARKS_PERSONAL})
_DISPATCHER = _VIEWER | {P.ALERTS_HANDLE}
_GIS_ADMIN = _DISPATCHER | {P.BOOKMARKS_SHARED, P.GEOFENCES_MANAGE, P.GIS_MANAGE}
ROLE_PERMISSIONS: dict[str, frozenset[Permission]] = {
    "viewer": _VIEWER,
    "dispatcher": _DISPATCHER,
    "gis_admin": _GIS_ADMIN,
    "system_admin": _GIS_ADMIN | {P.DATA_SOURCES_MANAGE, P.USERS_MANAGE, P.AUDIT_VIEW},
}


def permissions_of(roles: Iterable[str]) -> frozenset[Permission]:
    return frozenset().union(*(ROLE_PERMISSIONS.get(r, frozenset()) for r in roles))


@dataclass(frozen=True)
class require:  # lowercase: reads as a function at the call site, Depends(require(P.X))
    permission: Permission

    async def __call__(self, user: Annotated[CurrentUser, Depends(current_user)]) -> CurrentUser:
        if self.permission not in permissions_of(user.roles):
            raise HTTPException(403, "Forbidden")
        return user


@dataclass(frozen=True)
class require_ws:
    """WebSocket variant of `require` that also checks Origin (CsrfMiddleware and CORS skip
    websocket scopes): exact match against ALLOWED_ORIGINS, a missing Origin is refused.
    Raises WebSocketException, which refuses the handshake (HTTP 403) before accept; the
    gateway calls it again on an open socket and closes with the code (4401 / 4403 / 1008).
    Never refreshes the session's idle timer: an open socket alone is not user activity."""

    permission: Permission

    async def __call__(self, websocket: WebSocket) -> CurrentUser:
        if websocket.headers.get("origin") not in websocket.app.state.settings.allowed_origins:
            raise WebSocketException(1008, "Origin not allowed")
        try:
            # Own DB session: get_db would hold a pooled connection for the socket's lifetime.
            async with websocket.app.state.db() as db:
                user = await signed_in(websocket, db, refresh=False)
            return await require(self.permission)(user)
        except HTTPException as exc:
            raise WebSocketException(4401 if exc.status_code == 401 else 4403) from None


def _calls(dependant: Dependant) -> Iterator[object]:
    for d in dependant.dependencies:
        yield d.call
        yield from _calls(d)


def api_routes(routes: Sequence[BaseRoute]) -> Iterator[RouteContext]:
    """Every /api/v1 HTTP and WebSocket route, flattened through included routers."""
    for r in iter_route_contexts(routes):
        if isinstance(r.original_route, APIRoute | APIWebSocketRoute) and (r.path or "").startswith(
            API_PREFIX
        ):
            yield r


def access(route: RouteContext) -> str | None:
    """The route's declared access: a permission value, "authenticated", "public" or None."""
    calls = list(_calls(route.dependant))
    perms = [c.permission.value for c in calls if isinstance(c, require | require_ws)]
    if perms:
        return ",".join(sorted(set(perms)))
    if current_user in calls:
        return "authenticated"
    return "public" if public in calls else None


def check_routes(routes: Sequence[BaseRoute]) -> None:
    """Fail fast if any /api/v1 route declares no access (deny by default)."""
    missing = [
        f"{sorted(r.methods or {'WS'})} {r.path}" for r in api_routes(routes) if access(r) is None
    ]
    if missing:
        raise RuntimeError(f"Routes without a permission or public marker: {missing}")
    # Mounts, hosts and plain Starlette routes cannot carry markers: none may serve /api/v1.
    opaque = [
        f"{type(r.original_route).__name__} {r.path!r}"
        for r in iter_route_contexts(routes)
        if not isinstance(r.original_route, APIRoute | APIWebSocketRoute)
        and ((p := r.path or "").startswith(API_PREFIX) or API_PREFIX.startswith(p))
    ]
    if opaque:
        raise RuntimeError(f"Non-API routes may not serve {API_PREFIX}: {opaque}")
