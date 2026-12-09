"""SSRF-safe outbound GET for every server-side call (SPEC §5.3 safe_fetch, §5.8; gap G3).

Per hop: http/https only, no userinfo, host must be on EGRESS_ALLOWLIST (internet) or
INTERNAL_ALLOWLIST (host AND port); DNS is resolved here and every answer is checked; the
request then goes to that vetted IP with the original Host header and TLS SNI, so a second
DNS answer (rebinding) is never used. Redirects are followed by hand, each hop re-checked.

With HTTPS_PROXY set, internet hosts go through the proxy by name: the allowlist and any
local DNS answer are still checked, but IP pinning is delegated to the proxy. Internal hosts
never use the proxy. Header size is bounded by h11 (100 KiB per incomplete event).

CA_BUNDLE (PEM file) adds an internal CA, e.g. for internal ArcGIS or a TLS-inspecting proxy, to
httpx's default trust store; hostname checks stay on.

Usable without the API's secrets: the worker builds `EgressSettings()` on its own.
"""

import asyncio
import functools
import ipaddress
import socket
import ssl
import zlib
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from enum import StrEnum
from typing import Annotated

import httpx
import structlog
from prometheus_client import Counter
from pydantic import FilePath, field_validator
from pydantic_settings import BaseSettings, NoDecode

log = structlog.get_logger("vtc_api.net")
# Per process (api and worker); bounded label: ErrorCode values only.
UPSTREAM_ERRORS = Counter("vtc_upstream_errors", "safe_fetch failures by error code", ["code"])

IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
Resolver = Callable[[str, int], Awaitable[list[str]]]
CommaList = Annotated[list[str], NoDecode]

MAX_REDIRECTS = 3
DEFAULT_PORTS = {"http": 80, "https": 443}
METADATA = {ipaddress.ip_address("169.254.169.254"), ipaddress.ip_address("fd00:ec2::254")}
NAT64 = ipaddress.ip_network("64:ff9b::/96")
REDIRECT_CODES = {301, 302, 303, 307, 308}
# One coding at most: stacked codings let a tiny body explode past max_bytes in one step.
DECODERS = {"gzip": 16 + zlib.MAX_WBITS, "x-gzip": 16 + zlib.MAX_WBITS, "deflate": zlib.MAX_WBITS}
CREDENTIAL_HEADERS = ("authorization", "cookie", "proxy-authorization", "x-esri-authorization")
DEV_EGRESS = (
    "api.open-meteo.com,marine-api.open-meteo.com,api.rainviewer.com,"
    "tilecache.rainviewer.com,opensky-network.org,auth.opensky-network.org,api.adsb.lol"
)


class ErrorCode(StrEnum):
    INVALID_URL = "invalid_url"
    SCHEME_NOT_ALLOWED = "scheme_not_allowed"
    HOST_NOT_ALLOWED = "host_not_allowed"
    BLOCKED_ADDRESS = "blocked_address"
    DNS_FAILURE = "dns_failure"
    TOO_MANY_REDIRECTS = "too_many_redirects"
    RESPONSE_TOO_LARGE = "response_too_large"
    TIMEOUT = "timeout"
    UPSTREAM_ERROR = "upstream_error"
    UNSUPPORTED_ENCODING = "unsupported_encoding"


class SafeFetchError(Exception):
    """Message is the code only: safe to return to clients (no hosts or resolved IPs)."""

    def __init__(self, code: ErrorCode) -> None:
        super().__init__(code.value)
        self.code = code
        UPSTREAM_ERRORS.labels(code.value).inc()  # every failure path raises exactly one


@dataclass(frozen=True)
class SafeResponse:
    status_code: int
    headers: httpx.Headers
    content: bytes
    url: str  # final URL after redirects, by host name


def _norm_host(host: str) -> str:
    """Lowercase, drop trailing dot, canonical form for IP literals."""
    host = host.strip().strip("[]").lower().rstrip(".")
    try:
        return str(ipaddress.ip_address(host))
    except ValueError:
        return host


def _host_port(host: str, port: int) -> str:
    return f"[{host}]:{port}" if ":" in host else f"{host}:{port}"


class EgressSettings(BaseSettings):
    egress_allowlist: CommaList = DEV_EGRESS.split(",")  # exact host or *.suffix
    internal_allowlist: CommaList = []  # host:port, allowed even though private
    https_proxy: str | None = None
    ca_bundle: FilePath | None = None  # must exist at startup

    @field_validator("ca_bundle", mode="before")
    @classmethod
    def empty_is_none(cls, v: object) -> object:
        return v or None  # compose passes "" when unset

    @field_validator("ca_bundle")
    @classmethod
    def ca_bundle_loads(cls, v: FilePath | None) -> FilePath | None:
        try:
            if v:
                _ssl_context(str(v))
        except ssl.SSLError:
            raise ValueError("must be a PEM file of CA certificates") from None
        return v

    @field_validator("egress_allowlist", "internal_allowlist", mode="before")
    @classmethod
    def split_commas(cls, v: object) -> object:
        return [p.strip() for p in v.split(",") if p.strip()] if isinstance(v, str) else v

    @field_validator("egress_allowlist")
    @classmethod
    def egress_entries(cls, v: list[str]) -> list[str]:
        out = []
        for entry in v:
            name = entry.removeprefix("*.")
            if not name.isascii() or "*" in name or not name.strip("."):
                raise ValueError("entries must be ASCII (punycode) hosts or *.suffix")
            out.append(entry.lower().rstrip("."))
        return out

    @field_validator("internal_allowlist")
    @classmethod
    def internal_entries(cls, v: list[str]) -> list[str]:
        out = []
        for entry in v:
            host, _, port = entry.rpartition(":")
            if not host or not port.isdigit() or not 0 < int(port) < 65536:
                raise ValueError("entries must be host:port (IPv6 as [addr]:port)")
            out.append(_host_port(_norm_host(host), int(port)))
        return out

    @field_validator("https_proxy")
    @classmethod
    def proxy_scheme(cls, v: str | None) -> str | None:
        if v and not v.startswith(("http://", "https://")):
            raise ValueError("must be an http:// or https:// proxy URL")
        return v or None


@functools.cache
def _ssl_context(ca_bundle: str) -> ssl.SSLContext:
    ctx = httpx.create_ssl_context(trust_env=False)  # httpx default trust (certifi)
    ctx.load_verify_locations(cafile=ca_bundle)
    return ctx


async def system_resolve(host: str, port: int) -> list[str]:
    infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return [str(info[4][0]) for info in infos]


def _embedded_v4(ip: ipaddress.IPv6Address) -> list[ipaddress.IPv4Address]:
    found = [ip.ipv4_mapped, ip.sixtofour, *(ip.teredo or ())]
    if ip in NAT64:
        found.append(ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF))
    return [v4 for v4 in found if v4 is not None]


def _blocked(ip: IPAddress, internal: bool) -> bool:
    if ip in METADATA or ip.is_unspecified:
        return True  # never, not even for listed internal hosts
    if isinstance(ip, ipaddress.IPv6Address) and any(
        _blocked(v4, internal) for v4 in _embedded_v4(ip)
    ):
        return True
    if internal:
        return False
    site_local = isinstance(ip, ipaddress.IPv6Address) and ip.is_site_local
    return not ip.is_global or ip.is_multicast or site_local


def _check_url(url: httpx.URL, settings: EgressSettings) -> tuple[str, int, bool]:
    """Return (normalised host, port, is_internal) or raise."""
    if url.scheme not in DEFAULT_PORTS:
        raise SafeFetchError(ErrorCode.SCHEME_NOT_ALLOWED)
    host = _norm_host(url.raw_host.decode("ascii"))  # IDN arrives as punycode
    if url.userinfo or not host:
        raise SafeFetchError(ErrorCode.INVALID_URL)
    port = url.port or DEFAULT_PORTS[url.scheme]
    if _host_port(host, port) in settings.internal_allowlist:
        return host, port, True
    for entry in settings.egress_allowlist:
        if host == entry or (entry.startswith("*.") and host.endswith(entry[1:])):
            return host, port, False
    raise SafeFetchError(ErrorCode.HOST_NOT_ALLOWED)


async def _vet(
    host: str, port: int, internal: bool, resolver: Resolver, via_proxy: bool
) -> str | None:
    """Return the IP to connect to; None only when the proxy resolves instead of us."""
    try:
        answers = [str(ipaddress.ip_address(host))]
    except ValueError:
        try:
            answers = await resolver(host, port)
        except OSError:
            if via_proxy:
                return None
            log.warning("safe_fetch_dns_failure", host=host)
            raise SafeFetchError(ErrorCode.DNS_FAILURE) from None
    if not answers:
        log.warning("safe_fetch_dns_failure", host=host)
        raise SafeFetchError(ErrorCode.DNS_FAILURE)
    for answer in answers:
        try:
            bad = _blocked(ipaddress.ip_address(answer), internal)
        except ValueError:
            bad = True
        if bad:  # one bad record blocks the request
            log.warning("safe_fetch_blocked_address", host=host, addresses=answers)
            raise SafeFetchError(ErrorCode.BLOCKED_ADDRESS)
    return answers[0]


async def vet_internal(
    host: str, port: int, settings: EgressSettings, resolver: Resolver = system_resolve
) -> str:
    """The vetted IP for a raw socket to an internal receiver (worker stream adapters, T-204):
    host:port must be on INTERNAL_ALLOWLIST, then the same DNS answer checks as safe_fetch.
    Connect or listen with the returned IP, never the name (no second DNS answer)."""
    host = _norm_host(host)
    if not host or _host_port(host, port) not in settings.internal_allowlist:
        raise SafeFetchError(ErrorCode.HOST_NOT_ALLOWED)
    ip = await _vet(host, port, True, resolver, via_proxy=False)
    assert ip is not None  # None only when a proxy resolves
    return ip


async def vet_websocket(
    url: str, settings: EgressSettings, resolver: Resolver = system_resolve
) -> tuple[httpx.URL, str]:
    """(url, vetted IP) for a WebSocket stream (DL-04): the same host allowlist and DNS answer
    checks as safe_fetch, wss:// against EGRESS_ALLOWLIST. Plain ws:// only for a host:port on
    INTERNAL_ALLOWLIST. Connect to the returned IP, never the name (no second DNS answer).
    shortcut: HTTPS_PROXY is not used for streams, upgrade when a proxied site needs one."""
    target = httpx.URL(url)
    secure = target.scheme == "wss"
    if target.scheme not in ("ws", "wss"):
        raise SafeFetchError(ErrorCode.SCHEME_NOT_ALLOWED)
    host, port, internal = _check_url(
        target.copy_with(scheme="https" if secure else "http"), settings
    )
    if not (secure or internal):
        raise SafeFetchError(ErrorCode.SCHEME_NOT_ALLOWED)
    ip = await _vet(host, port, internal, resolver, via_proxy=False)
    assert ip is not None  # None only when a proxy resolves
    return target, ip


async def safe_fetch(
    url: str,
    *,
    settings: EgressSettings,
    headers: Mapping[str, str] | None = None,
    connect_timeout: float = 5.0,
    read_timeout: float = 10.0,
    total_timeout: float = 20.0,
    max_bytes: int = 5 * 1024 * 1024,
    resolver: Resolver = system_resolve,
    transport: httpx.AsyncBaseTransport | None = None,  # tests only
    form: Mapping[str, str] | None = None,
) -> SafeResponse:
    """GET `url` within the allowlists (POST of `form` as x-www-form-urlencoded when given: OAuth
    token endpoints; a redirect then fails, so the form is never replayed elsewhere). Raises
    SafeFetchError; non-2xx is returned as is."""
    try:
        async with asyncio.timeout(total_timeout):
            return await _fetch(
                url,
                settings,
                headers,
                connect_timeout,
                read_timeout,
                max_bytes,
                resolver,
                transport,
                form,
            )
    except (TimeoutError, httpx.TimeoutException):
        raise SafeFetchError(ErrorCode.TIMEOUT) from None
    except httpx.InvalidURL:
        raise SafeFetchError(ErrorCode.INVALID_URL) from None
    except (httpx.HTTPError, zlib.error) as exc:
        # No query string in logs: it may carry API keys.
        safe_url = str(httpx.URL(url).copy_with(query=None, fragment=None))
        log.warning("safe_fetch_upstream_error", url=safe_url, error=type(exc).__name__)
        raise SafeFetchError(ErrorCode.UPSTREAM_ERROR) from None


async def _fetch(
    url: str,
    settings: EgressSettings,
    headers: Mapping[str, str] | None,
    connect_timeout: float,
    read_timeout: float,
    max_bytes: int,
    resolver: Resolver,
    transport: httpx.AsyncBaseTransport | None,
    form: Mapping[str, str] | None = None,
) -> SafeResponse:
    target = httpx.URL(url)
    send_headers = httpx.Headers(headers)
    timeout = httpx.Timeout(read_timeout, connect=connect_timeout)
    started_internal: bool | None = None
    for _ in range(MAX_REDIRECTS + 1):
        host, port, internal = _check_url(target, settings)
        if started_internal is None:
            started_internal = internal
        elif internal and not started_internal:  # internet host must not bounce us inside
            raise SafeFetchError(ErrorCode.HOST_NOT_ALLOWED)
        proxy = None if internal else settings.https_proxy
        ip = await _vet(host, port, internal, resolver, via_proxy=proxy is not None)
        extensions = {}
        request_url = target
        if proxy is None and ip is not None:  # pin the vetted IP, keep the name for Host/SNI
            request_url = target.copy_with(host=ip)
            send_headers["Host"] = target.netloc.decode("ascii")
            if target.scheme == "https":
                extensions["sni_hostname"] = host
        else:
            send_headers.pop("Host", None)
        # One client per hop: no pooled connection is reused for a different host name.
        verify = _ssl_context(str(settings.ca_bundle)) if settings.ca_bundle else True
        hop_transport = transport or httpx.AsyncHTTPTransport(
            proxy=proxy, trust_env=False, verify=verify
        )
        async with (
            httpx.AsyncClient(transport=hop_transport, timeout=timeout, trust_env=False) as client,
            client.stream(
                "POST" if form is not None else "GET",
                request_url,
                headers=send_headers,
                extensions=extensions,
                data=form,
            ) as resp,
        ):
            if resp.status_code in REDIRECT_CODES and "location" in resp.headers:
                if form is not None:
                    raise SafeFetchError(ErrorCode.UPSTREAM_ERROR)
                next_url = target.join(resp.headers["location"])
                if (next_url.scheme, next_url.host, next_url.port) != (
                    target.scheme,
                    target.host,
                    target.port,
                ):
                    for name in CREDENTIAL_HEADERS:
                        send_headers.pop(name, None)
                target = next_url
                continue
            if int(resp.headers.get("content-length") or 0) > max_bytes:
                raise SafeFetchError(ErrorCode.RESPONSE_TOO_LARGE)
            body = await _read_capped(resp, max_bytes)
            return SafeResponse(resp.status_code, resp.headers, bytes(body), str(target))
    raise SafeFetchError(ErrorCode.TOO_MANY_REDIRECTS)


async def _read_capped(resp: httpx.Response, max_bytes: int) -> bytes:
    """Decode by hand so max_bytes bounds the decoded size at every step (bomb-safe)."""
    coding = resp.headers.get("content-encoding", "identity").strip().lower()
    if coding not in DECODERS and coding not in ("identity", ""):
        raise SafeFetchError(ErrorCode.UNSUPPORTED_ENCODING)
    decoder = zlib.decompressobj(DECODERS[coding]) if coding in DECODERS else None
    body = bytearray()
    async for raw in resp.aiter_raw():
        # max_length leaves the rest in unconsumed_tail; hitting it already means too large.
        body += decoder.decompress(raw, max_bytes - len(body) + 1) if decoder else raw
        if len(body) > max_bytes:
            raise SafeFetchError(ErrorCode.RESPONSE_TOO_LARGE)
    if decoder:
        body += decoder.flush()
        if len(body) > max_bytes:
            raise SafeFetchError(ErrorCode.RESPONSE_TOO_LARGE)
    return bytes(body)
