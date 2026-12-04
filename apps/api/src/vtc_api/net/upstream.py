"""Upstream JSON for proxy routes (ArcGIS, source test): safe_fetch errors become client-safe
`UpstreamError`s (app.py renders them as the uniform error body). Messages never carry URLs,
hosts, resolved IPs or upstream bodies."""

import json
from collections.abc import Awaitable, Callable, Mapping

from vtc_api.net.safe_fetch import ErrorCode, SafeFetchError, SafeResponse

Fetch = Callable[..., Awaitable[SafeResponse]]

# Refused before any byte left: the URL (or its DNS) is the problem, not the upstream.
REFUSED = {
    ErrorCode.INVALID_URL,
    ErrorCode.SCHEME_NOT_ALLOWED,
    ErrorCode.HOST_NOT_ALLOWED,
    ErrorCode.BLOCKED_ADDRESS,
}


class UpstreamError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(code)
        self.status, self.code, self.message = status, code, message


def _no_constant(name: str) -> object:
    raise ValueError(name)  # NaN/Infinity: not JSON, and unencodable in our responses


async def fetch_json(
    fetch: Fetch,
    url: str,
    *,
    headers: Mapping[str, str] | None = None,
    max_bytes: int,
    total_timeout: float,
) -> object:
    try:
        resp = await fetch(url, headers=headers, max_bytes=max_bytes, total_timeout=total_timeout)
    except SafeFetchError as exc:
        if exc.code in REFUSED:
            raise UpstreamError(422, exc.code.value, "Upstream URL is not allowed") from None
        if exc.code is ErrorCode.TIMEOUT:
            raise UpstreamError(504, exc.code.value, "Upstream timed out") from None
        raise UpstreamError(502, exc.code.value, "Upstream request failed") from None
    if not 200 <= resp.status_code < 300:
        msg = f"Upstream returned HTTP {resp.status_code}"
        raise UpstreamError(502, "upstream_status", msg)
    try:
        return json.loads(resp.content, parse_constant=_no_constant)
    except (ValueError, RecursionError):  # incl. UnicodeDecodeError; deep nesting
        raise UpstreamError(502, "bad_upstream_response", "Upstream did not return JSON") from None
