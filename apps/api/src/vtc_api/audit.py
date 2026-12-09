"""Audit trail writer (T-105, SPEC §6.1, NFR-6, NFR-9): append-only rows for every state change.

Handlers call `audit()` in the same DB session as their change, before commit: if the audit
insert fails, the change rolls back. `AuditMiddleware` (app.py) is the safety net: a mutating
/api/v1 request by a signed-in user that wrote no row of its own gets a generic one (method,
route template, status) after the response, so new routes are audited by default.
The viewer and CSV export live in audit_view.py.

Rows hold the actor's user_id only (PDPA erasure pseudonymises `users`; audit rows stay).
Diffs redact secrets and identity fields; IPs are stored truncated to /24 (IPv4) or /48 (IPv6).
"""

import ipaddress
import re
from typing import Any

import structlog
from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from vtc_api.db.models import AuditLog

REDACTED = "[redacted]"
SECRET_KEY = re.compile(r"password|secret|token|hash|credential|api_?key", re.IGNORECASE)
IDENTITY_KEYS = frozenset({"email", "display_name"})  # live in `users` only (PDPA)
USER_AGENT_MAX = 256


def truncate_ip(ip: str | None) -> str | None:
    """Client IP as its /24 (IPv4) or /48 (IPv6) network; None if not an IP."""
    try:
        addr = ipaddress.ip_address(ip or "")
    except ValueError:
        return None
    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped:
        addr = addr.ipv4_mapped  # dual-stack listener: a /48 would keep the whole IPv4 address
    prefix = 24 if addr.version == 4 else 48
    return str(ipaddress.ip_network(f"{addr}/{prefix}", strict=False))


def scrub(data: dict[str, Any] | None) -> dict[str, Any] | None:
    if data is None:
        return None
    return {
        k: REDACTED if k in IDENTITY_KEYS or SECRET_KEY.search(k) else v for k, v in data.items()
    }


def diff(
    before: dict[str, Any] | None, after: dict[str, Any] | None
) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """Only the keys that changed, when both sides are given."""
    if before is None or after is None:
        return before, after
    keys = [k for k in before.keys() | after.keys() if before.get(k) != after.get(k)]
    return {k: before[k] for k in keys if k in before}, {k: after[k] for k in keys if k in after}


async def audit(
    db: AsyncSession,
    request: Request,
    action: str,
    entity: str,
    entity_id: object = None,
    *,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
) -> None:
    """Add an audit row to the caller's transaction (flushed now, so a failure raises here).
    The actor is `request.state.user_id` (set by current_user, or by login)."""
    old, new = diff(before, after)
    db.add(
        AuditLog(
            user_id=getattr(request.state, "user_id", None),
            action=action,
            entity=entity,
            entity_id=None if entity_id is None else str(entity_id),
            before=scrub(old),
            after=scrub(new),
            ip=truncate_ip(request.client.host if request.client else None),
            request_id=structlog.contextvars.get_contextvars().get("request_id"),
            user_agent=request.headers.get("user-agent", "")[:USER_AGENT_MAX] or None,
        )
    )
    await db.flush()
    request.state.audited = True
