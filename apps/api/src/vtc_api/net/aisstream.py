"""aisstream.io WebSocket client (DL-04), shared by the worker adapter and the source test.

The host passes safe_fetch's egress rules (vet_websocket) and the socket goes to the vetted IP.
The API key is sent once, in the subscription message; it is in no exception text, log line or
response. Every failure ends as an AisStreamError whose text is a fixed code.
"""

import asyncio
import json
import logging
import socket
from collections.abc import AsyncGenerator
from typing import Any

import httpx
from cryptography.fernet import Fernet, InvalidToken
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, WebSocketException

from vtc_api.net.safe_fetch import (
    EgressSettings,
    Resolver,
    _ssl_context,
    system_resolve,
    vet_websocket,
)

URL = "wss://stream.aisstream.io/v0/stream"
CONNECT_TIMEOUT_S = 10.0
IDLE_TIMEOUT_S = 120.0  # no message at all: the connection is dead, reconnect
MAX_MESSAGE = 64 * 1024
DEFAULT_BBOX = (5.5, 96.5, 20.5, 106.0)  # Thailand: lat_min, lon_min, lat_max, lon_max
FILTER = ["PositionReport", "ShipStaticData", "StandardClassBPositionReport"]
# websockets logs frames at DEBUG, and the subscription frame holds the API key: log nowhere.
QUIET = logging.getLogger("vtc_api.net.aisstream.websocket")
QUIET.propagate = False
QUIET.setLevel(logging.WARNING)  # frames are logged at DEBUG
QUIET.addHandler(logging.NullHandler())


class AisStreamError(Exception):
    """Health text: a code only (connect_failed, rejected, closed, idle, secret_unreadable)."""


def valid_bbox(config: dict[str, Any]) -> None:
    """config of an aisstream source: only `bbox` [lat_min, lon_min, lat_max, lon_max]."""
    bbox = config.get("bbox")
    ok = set(config) <= {"bbox"} and (
        bbox is None
        or (
            isinstance(bbox, list) and len(bbox) == 4
            and all(isinstance(v, int | float) and not isinstance(v, bool) for v in bbox)
            and -90 <= bbox[0] < bbox[2] <= 90 and -180 <= bbox[1] < bbox[3] <= 180
        )
    )  # fmt: skip
    if not ok:
        raise ValueError("config must be empty or {bbox: [lat_min, lon_min, lat_max, lon_max]}")


def open_key(secret_enc: bytes | None, secrets_key: str) -> str:
    """The API key from a data_sources.secret_enc Fernet token."""
    if secret_enc is None:
        raise AisStreamError("no_key")
    try:
        return Fernet(secrets_key).decrypt(secret_enc).decode().strip()
    except (InvalidToken, ValueError):
        raise AisStreamError("secret_unreadable") from None


async def messages(
    key: str,
    bbox: tuple[float, float, float, float],  # lat_min, lon_min, lat_max, lon_max
    egress: EgressSettings,
    *,
    url: str = URL,
    resolver: Resolver = system_resolve,
) -> AsyncGenerator[dict[str, Any]]:
    """Connect, subscribe, yield every JSON object until the stream ends (then AisStreamError)."""
    target, ip = await vet_websocket(url, egress, resolver)  # SafeFetchError: refused
    secure = target.scheme == "wss"
    port = target.port or (443 if secure else 80)
    hello = {
        "APIKey": key,
        "BoundingBoxes": [[[bbox[0], bbox[1]], [bbox[2], bbox[3]]]],
        "FilterMessageTypes": FILTER,
    }
    try:
        async with asyncio.timeout(CONNECT_TIMEOUT_S):
            sock = socket.socket(socket.AF_INET6 if ":" in ip else socket.AF_INET)
            try:
                sock.setblocking(False)
                await asyncio.get_running_loop().sock_connect(sock, (ip, port))
            except BaseException:
                sock.close()
                raise
            # SNI and Host keep the name; only the TCP peer is the vetted IP
            ssl_ctx = None
            if secure:  # same trust as safe_fetch: certifi, or the configured CA bundle
                ca = egress.ca_bundle
                ssl_ctx = _ssl_context(str(ca)) if ca else httpx.create_ssl_context(trust_env=False)
            ws = await connect(
                str(target), sock=sock, ssl=ssl_ctx, proxy=None, max_size=MAX_MESSAGE,
                open_timeout=CONNECT_TIMEOUT_S, logger=QUIET,
            )  # fmt: skip
    except (OSError, TimeoutError, WebSocketException):
        raise AisStreamError("connect_failed") from None
    try:
        await ws.send(json.dumps(hello))  # within 3 s of connecting, or aisstream hangs up
        while True:
            raw = await asyncio.wait_for(ws.recv(), IDLE_TIMEOUT_S)
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if isinstance(msg, dict) and "error" in msg:  # e.g. a bad API key
                raise AisStreamError("rejected")
            if isinstance(msg, dict):
                yield msg
    except ConnectionClosed:
        raise AisStreamError("closed") from None
    except TimeoutError:
        raise AisStreamError("idle") from None
    finally:
        await ws.close()
