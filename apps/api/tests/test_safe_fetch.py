"""SSRF-safe outbound client (T-106, SPEC §5.3 safe_fetch, §5.8 outbound)."""

import asyncio
import datetime
import gzip
import ssl
import threading
import tracemalloc
import zlib
from collections.abc import Callable, Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from pydantic import ValidationError
from structlog.testing import capture_logs
from vtc_api.net.safe_fetch import (
    EgressSettings,
    ErrorCode,
    Resolver,
    SafeFetchError,
    SafeResponse,
    safe_fetch,
    system_resolve,
    vet_internal,
)

EGRESS = "api.open-meteo.com,*.rainviewer.com"
INTERNAL = "gis.corp.internal:443,10.1.2.3:10110,169.254.169.254:80"


def cfg(egress: str = EGRESS, internal: str = INTERNAL, **kw: str) -> EgressSettings:
    return EgressSettings(egress_allowlist=egress, internal_allowlist=internal, **kw)  # type: ignore[arg-type]


def dns(*answers: list[str]) -> tuple[Resolver, list[str]]:
    """Mock resolver: returns answers in order (last one repeats); records hosts asked."""
    asked: list[str] = []

    async def resolve(host: str, port: int) -> list[str]:
        asked.append(host)
        return answers[min(len(asked), len(answers)) - 1]

    return resolve, asked


def recorder(
    respond: Callable[[httpx.Request], httpx.Response] | None = None,
) -> tuple[httpx.MockTransport, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        resp = respond(request) if respond else httpx.Response(200, content=b"ok")
        # Fresh response on the raw stream, like a real transport (content= is pre-read).
        return httpx.Response(resp.status_code, headers=resp.headers, stream=resp.stream)

    return httpx.MockTransport(handler), seen


PUBLIC = ["93.184.216.34"]

# (url, mocked DNS answer, expected code). Allowlisted names whose DNS is hostile come first.
HOSTILE: list[tuple[str, list[str], ErrorCode]] = [
    ("https://api.open-meteo.com/", ["127.0.0.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["10.0.0.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["172.16.5.4"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["192.168.1.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["100.64.0.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["169.254.169.254"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["0.0.0.0"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["224.0.0.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["233.1.1.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["198.18.0.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["240.0.0.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["::1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["::"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["fe80::1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["fd12:3456::1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["fec0::1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["ff02::1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["fd00:ec2::254"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["::ffff:127.0.0.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["64:ff9b::a9fe:a9fe"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", ["2002:a9fe:a9fe::"], ErrorCode.BLOCKED_ADDRESS),
    (
        "https://api.open-meteo.com/",
        ["2001:0:4136:e378:8000:63bf:f5ff:fffe"],
        ErrorCode.BLOCKED_ADDRESS,
    ),
    ("https://api.open-meteo.com/", ["8.8.8.8", "10.0.0.1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://tiles.rainviewer.com/", ["8.8.8.8", "::1"], ErrorCode.BLOCKED_ADDRESS),
    ("https://api.open-meteo.com/", [], ErrorCode.DNS_FAILURE),
    ("https://api.open-meteo.com/", ["not-an-ip"], ErrorCode.BLOCKED_ADDRESS),
    # Not allowlisted: refused before DNS.
    ("http://127.1/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://0x7f000001/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://2130706433/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://017700000001/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://127.0.0.1/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://localhost/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://[::1]/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://[::ffff:127.0.0.1]/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://[64:ff9b::a9fe:a9fe]/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://[2002:a9fe:a9fe::]/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://100.64.0.1/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://169.254.169.254:8080/latest/meta-data/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://metadata.google.internal/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://instance-data/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://192.168.0.10/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("https://evil.com/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("https://api.open-meteo.com.evil.com/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("https://rainviewer.com/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),  # *.x is not the apex
    ("https://evilrainviewer.com/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("https://аpi.open-meteo.com/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),  # Cyrillic a
    ("https://gis.corp.internal:8443/", ["10.9.9.9"], ErrorCode.HOST_NOT_ALLOWED),
    ("http://gis.corp.internal/", ["10.9.9.9"], ErrorCode.HOST_NOT_ALLOWED),  # port 80
    ("http://10.1.2.3:10111/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ("http://10.1.2.4:10110/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    # Metadata stays blocked even when someone lists it as internal.
    ("http://169.254.169.254/", PUBLIC, ErrorCode.BLOCKED_ADDRESS),
    ("https://user@api.open-meteo.com/", PUBLIC, ErrorCode.INVALID_URL),
    ("https://user:pw@api.open-meteo.com/", PUBLIC, ErrorCode.INVALID_URL),
    ("http://[::1/", PUBLIC, ErrorCode.INVALID_URL),
    ("file:///etc/passwd", PUBLIC, ErrorCode.SCHEME_NOT_ALLOWED),
    ("gopher://api.open-meteo.com:70/_x", PUBLIC, ErrorCode.SCHEME_NOT_ALLOWED),
    ("ftp://api.open-meteo.com/", PUBLIC, ErrorCode.SCHEME_NOT_ALLOWED),
    ("dict://api.open-meteo.com:11211/", PUBLIC, ErrorCode.SCHEME_NOT_ALLOWED),
]


@pytest.mark.parametrize(("url", "answer", "code"), HOSTILE)
async def test_hostile_urls_are_blocked(url: str, answer: list[str], code: ErrorCode) -> None:
    resolver, _ = dns(answer)
    transport, seen = recorder()
    with pytest.raises(SafeFetchError) as err:
        await safe_fetch(url, settings=cfg(), resolver=resolver, transport=transport)
    assert err.value.code is code
    assert seen == []  # nothing ever left the process
    assert not any(ip in str(err.value) for ip in answer)  # resolved IPs never reach clients


@pytest.mark.parametrize("host", ["127.1", "0x7f000001", "2130706433", "017700000001"])
async def test_numeric_ipv4_forms_resolve_to_loopback_and_are_blocked(host: str) -> None:
    """Even if allowlisted, the real resolver turns these into 127.0.0.1, which is refused."""
    with pytest.raises(SafeFetchError) as err:
        await safe_fetch(f"http://{host}/", settings=cfg(egress=host), resolver=system_resolve)
    assert err.value.code is ErrorCode.BLOCKED_ADDRESS


@pytest.mark.parametrize(
    ("host", "port", "answer", "result"),
    [
        ("gis.corp.internal", 443, ["10.9.8.7"], "10.9.8.7"),  # private is fine when listed
        ("GIS.corp.internal.", 443, ["10.9.8.7"], "10.9.8.7"),  # normalised like URLs
        ("10.1.2.3", 10110, [], "10.1.2.3"),  # IP literal: no DNS
        ("gis.corp.internal", 444, ["10.9.8.7"], ErrorCode.HOST_NOT_ALLOWED),  # port is listed too
        ("api.open-meteo.com", 443, PUBLIC, ErrorCode.HOST_NOT_ALLOWED),  # egress list: no
        ("gis.corp.internal", 443, ["169.254.169.254"], ErrorCode.BLOCKED_ADDRESS),  # metadata
        ("169.254.169.254", 80, [], ErrorCode.BLOCKED_ADDRESS),  # even when listed
    ],
)
async def test_vet_internal_for_raw_sockets(
    host: str, port: int, answer: list[str], result: str | ErrorCode
) -> None:
    resolver, asked = dns(answer)
    if isinstance(result, ErrorCode):
        with pytest.raises(SafeFetchError) as err:
            await vet_internal(host, port, cfg(), resolver)
        assert err.value.code is result
    else:
        assert await vet_internal(host, port, cfg(), resolver) == result
    if result is ErrorCode.HOST_NOT_ALLOWED:
        assert asked == []  # refused before any DNS


async def test_dns_error_maps_to_dns_failure() -> None:
    async def broken(host: str, port: int) -> list[str]:
        raise OSError("nodename nor servname provided")

    with pytest.raises(SafeFetchError) as err:
        await safe_fetch("https://api.open-meteo.com/", settings=cfg(), resolver=broken)
    assert err.value.code is ErrorCode.DNS_FAILURE


async def test_allowed_internet_host_connects_to_vetted_ip_with_host_and_sni() -> None:
    resolver, _ = dns(PUBLIC)
    transport, seen = recorder()
    resp = await safe_fetch(
        "https://API.Open-Meteo.com/v1/forecast?x=1",
        settings=cfg(),
        resolver=resolver,
        transport=transport,
    )
    assert (resp.status_code, resp.content) == (200, b"ok")
    assert resp.url == "https://api.open-meteo.com/v1/forecast?x=1"
    (req,) = seen
    assert str(req.url) == "https://93.184.216.34/v1/forecast?x=1"
    assert req.headers["host"] == "api.open-meteo.com"
    # httpcore wraps TLS with server_hostname=sni_hostname, so the cert is checked for the name.
    assert req.extensions["sni_hostname"] == "api.open-meteo.com"


async def test_wildcard_suffix_and_ipv6_answer() -> None:
    resolver, _ = dns(["2606:4700::1"])
    transport, seen = recorder()
    await safe_fetch(
        "https://tilecache.rainviewer.com:8443/t.png",
        settings=cfg(),
        resolver=resolver,
        transport=transport,
    )
    assert str(seen[0].url) == "https://[2606:4700::1]:8443/t.png"
    assert seen[0].headers["host"] == "tilecache.rainviewer.com:8443"


async def test_listed_internal_host_passes_and_plain_http_has_no_sni() -> None:
    resolver, _ = dns(["10.20.30.40"])
    transport, seen = recorder()
    resp = await safe_fetch(
        "https://gis.corp.internal/arcgis/rest",
        settings=cfg(),
        resolver=resolver,
        transport=transport,
    )
    assert resp.status_code == 200
    assert seen[0].url.host == "10.20.30.40"
    transport, seen = recorder()
    await safe_fetch(
        "http://10.1.2.3:10110/", settings=cfg(), resolver=resolver, transport=transport
    )
    assert "sni_hostname" not in seen[0].extensions


async def test_dns_rebinding_cannot_reach_private_ip() -> None:
    """Resolver flips to private after the check; the connection still uses the vetted IP."""
    resolver, asked = dns(PUBLIC, ["127.0.0.1"])
    transport, seen = recorder()
    await safe_fetch(
        "https://api.open-meteo.com/", settings=cfg(), resolver=resolver, transport=transport
    )
    assert asked == ["api.open-meteo.com"]
    assert seen[0].url.host == "93.184.216.34"


async def test_redirect_hop_is_revalidated_and_drops_credentials_cross_origin() -> None:
    resolver, _ = dns(PUBLIC)

    def respond(req: httpx.Request) -> httpx.Response:
        if req.headers["host"] == "api.open-meteo.com":
            return httpx.Response(302, headers={"location": "https://tiles.rainviewer.com/z"})
        return httpx.Response(200, content=b"final")

    transport, seen = recorder(respond)
    resp = await safe_fetch(
        "https://api.open-meteo.com/a",
        settings=cfg(),
        headers={"Authorization": "Bearer t", "Accept": "x/y"},
        resolver=resolver,
        transport=transport,
    )
    assert (resp.content, resp.url) == (b"final", "https://tiles.rainviewer.com/z")
    assert "authorization" in seen[0].headers
    assert "authorization" not in seen[1].headers
    assert seen[1].headers["accept"] == "x/y"
    assert seen[1].extensions["sni_hostname"] == "tiles.rainviewer.com"


async def test_redirect_to_allowlisted_name_with_private_dns_is_blocked() -> None:
    async def resolver(host: str, port: int) -> list[str]:
        return ["10.0.0.7"] if host == "tiles.rainviewer.com" else PUBLIC

    transport, seen = recorder(
        lambda r: httpx.Response(301, headers={"location": "https://tiles.rainviewer.com/"})
    )
    with pytest.raises(SafeFetchError) as err:
        await safe_fetch(
            "https://api.open-meteo.com/", settings=cfg(), resolver=resolver, transport=transport
        )
    assert err.value.code is ErrorCode.BLOCKED_ADDRESS
    assert len(seen) == 1


async def test_proxy_keeps_hostname_and_still_applies_checks() -> None:
    settings = cfg(https_proxy="http://proxy.corp:3128")
    transport, seen = recorder()
    resolver, _ = dns(PUBLIC)
    await safe_fetch(
        "https://api.open-meteo.com/", settings=settings, resolver=resolver, transport=transport
    )
    assert seen[0].url.host == "api.open-meteo.com"
    assert "sni_hostname" not in seen[0].extensions

    # Local DNS unavailable behind the proxy: allowed, the proxy resolves and pins.
    async def no_dns(host: str, port: int) -> list[str]:
        raise OSError("no dns")

    await safe_fetch(
        "https://api.open-meteo.com/", settings=settings, resolver=no_dns, transport=transport
    )
    # But a private answer we can see is still refused, and the allowlist still applies.
    for url, answer, code in [
        ("https://api.open-meteo.com/", ["10.0.0.1"], ErrorCode.BLOCKED_ADDRESS),
        ("https://evil.com/", PUBLIC, ErrorCode.HOST_NOT_ALLOWED),
    ]:
        resolver, _ = dns(answer)
        with pytest.raises(SafeFetchError) as err:
            await safe_fetch(url, settings=settings, resolver=resolver, transport=transport)
        assert err.value.code is code
    # Internal hosts never go through the proxy: pinned to the vetted IP.
    resolver, _ = dns(["10.20.30.40"])
    await safe_fetch(
        "https://gis.corp.internal/", settings=settings, resolver=resolver, transport=transport
    )
    assert seen[-1].url.host == "10.20.30.40"


async def test_content_length_over_limit_is_refused_early() -> None:
    resolver, _ = dns(PUBLIC)
    transport, _ = recorder(lambda r: httpx.Response(200, content=b"x" * 11))
    with pytest.raises(SafeFetchError) as err:
        await safe_fetch(
            "https://api.open-meteo.com/",
            settings=cfg(),
            resolver=resolver,
            transport=transport,
            max_bytes=10,
        )
    assert err.value.code is ErrorCode.RESPONSE_TOO_LARGE


async def test_transport_errors_map_to_typed_codes() -> None:
    resolver, _ = dns(PUBLIC)

    def boom(exc: Exception) -> Callable[[httpx.Request], httpx.Response]:
        def raise_(r: httpx.Request) -> httpx.Response:
            raise exc

        return raise_

    for exc, code in [
        (httpx.ConnectError("refused 10.0.0.1"), ErrorCode.UPSTREAM_ERROR),
        (httpx.ReadTimeout("slow"), ErrorCode.TIMEOUT),
    ]:
        transport, _ = recorder(boom(exc))
        with pytest.raises(SafeFetchError) as err:
            await safe_fetch(
                "https://api.open-meteo.com/",
                settings=cfg(),
                resolver=resolver,
                transport=transport,
            )
        assert err.value.code is code
        assert "10.0.0.1" not in str(err.value)


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("egress_allowlist", "*"),
        ("egress_allowlist", "*.com.*"),
        ("egress_allowlist", "bücher.de"),
        ("internal_allowlist", "gis.corp.internal"),
        ("internal_allowlist", "gis.corp.internal:0"),
        ("internal_allowlist", "gis.corp.internal:http"),
        ("https_proxy", "socks5://proxy:1080"),
    ],
)
def test_settings_reject_bad_entries(field: str, value: str) -> None:
    with pytest.raises(ValidationError):
        EgressSettings(**{field: value})  # type: ignore[arg-type]


def test_settings_dev_defaults_and_env(monkeypatch: pytest.MonkeyPatch) -> None:
    s = EgressSettings()
    assert "api.open-meteo.com" in s.egress_allowlist
    assert "api.adsb.lol" in s.egress_allowlist
    assert s.internal_allowlist == []
    assert s.https_proxy is None
    monkeypatch.setenv("INTERNAL_ALLOWLIST", "GIS.corp.internal:443, [fd00::5]:10110")
    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.corp:3128")
    s = EgressSettings()
    assert s.internal_allowlist == ["gis.corp.internal:443", "[fd00::5]:10110"]
    assert s.https_proxy == "http://proxy.corp:3128"


async def test_ipv6_internal_entry_matches_normalised_literal() -> None:
    transport, seen = recorder()
    resolver, _ = dns(PUBLIC)
    await safe_fetch(
        "http://[fd00:0::5]:10110/",
        settings=cfg(internal="[fd00::5]:10110"),
        resolver=resolver,
        transport=transport,
    )
    assert seen[0].url.host == "fd00::5"


async def _get(
    respond: Callable[[httpx.Request], httpx.Response], max_bytes: int = 1024
) -> SafeResponse:
    resolver, _ = dns(PUBLIC)
    transport, _ = recorder(respond)
    return await safe_fetch(
        "https://api.open-meteo.com/",
        settings=cfg(),
        resolver=resolver,
        transport=transport,
        max_bytes=max_bytes,
    )


def encoded(body: bytes, coding: str) -> Callable[[httpx.Request], httpx.Response]:
    # stream=, not content=: content= would decode the bomb inside the test itself.
    headers = {"content-encoding": coding}
    return lambda r: httpx.Response(200, headers=headers, stream=httpx.ByteStream(body))


async def test_compression_bombs_are_bounded() -> None:
    single = gzip.compress(b"\0" * 50_000_000)  # ~50 KB on the wire
    double = gzip.compress(gzip.compress(b"\0" * 50_000_000))  # ~1-2 KB on the wire
    tracemalloc.start()
    try:
        for body, coding, code in [
            (single, "gzip", ErrorCode.RESPONSE_TOO_LARGE),
            (double, "gzip, gzip", ErrorCode.UNSUPPORTED_ENCODING),
            (double, "gzip,gzip", ErrorCode.UNSUPPORTED_ENCODING),
            (b"x", "br", ErrorCode.UNSUPPORTED_ENCODING),
            (b"not gzip", "gzip", ErrorCode.UPSTREAM_ERROR),
        ]:
            with pytest.raises(SafeFetchError) as err:
                await _get(encoded(body, coding), max_bytes=1024)
            assert err.value.code is code
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert peak < 5_000_000  # decoding stopped near max_bytes, not at 50 MB


@pytest.mark.parametrize(
    ("body", "coding"),
    [
        (gzip.compress(b"hello"), "gzip"),
        (gzip.compress(b"hello"), "X-Gzip"),
        (zlib.compress(b"hello"), "deflate"),
        (b"hello", "identity"),
    ],
)
async def test_single_supported_coding_is_decoded(body: bytes, coding: str) -> None:
    resp = await _get(encoded(body, coding), max_bytes=5)
    assert resp.content == b"hello"


async def test_non_redirect_3xx_and_missing_location_are_returned() -> None:
    for status in (304, 300, 302):
        resp = await _get(lambda r, s=status: httpx.Response(s))  # type: ignore[misc]
        assert resp.status_code == status


async def test_internet_host_cannot_redirect_to_internal_host() -> None:
    resolver, _ = dns(PUBLIC)
    transport, seen = recorder(
        lambda r: httpx.Response(302, headers={"location": "http://10.1.2.3:10110/"})
    )
    with pytest.raises(SafeFetchError) as err:
        await safe_fetch(
            "https://api.open-meteo.com/", settings=cfg(), resolver=resolver, transport=transport
        )
    assert err.value.code is ErrorCode.HOST_NOT_ALLOWED
    assert len(seen) == 1


async def test_upstream_error_log_has_no_query_string() -> None:
    def refuse(r: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    with capture_logs() as logs, pytest.raises(SafeFetchError):
        resolver, _ = dns(PUBLIC)
        transport, _ = recorder(refuse)
        await safe_fetch(
            "https://api.open-meteo.com/v1?apikey=s3cret#f",
            settings=cfg(),
            resolver=resolver,
            transport=transport,
        )
    assert logs[0]["url"] == "https://api.open-meteo.com/v1"
    assert "s3cret" not in repr(logs)


# --- Integration: real sockets against a local server, whitelisted as internal. ---


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # stdlib name
        port = int(self.server.server_address[1])  # type: ignore[index]
        routes = {
            "/redirect-private": "http://10.0.0.5/",
            "/redirect-other-port": f"http://127.0.0.1:{port + 1}/",
            "/redirect-ok": "/ok",
            "/loop": "/loop",
        }
        if self.path in routes:
            self.send_response(302)
            self.send_header("Location", routes[self.path])
            self.send_header("Content-Length", "0")
            self.end_headers()
        elif self.path == "/big":
            self.send_response(200)
            self.end_headers()  # no Content-Length: limit must hold while streaming
            self.wfile.write(b"x" * 4096)
        elif self.path == "/slow":
            threading.Event().wait(1.0)
            self.send_response(200)
            self.end_headers()
        else:
            self.send_response(200)
            self.send_header("Content-Length", "2")
            self.end_headers()
            self.wfile.write(b"ok")

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def server() -> Iterator[tuple[str, EgressSettings]]:
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{port}", cfg(egress="", internal=f"127.0.0.1:{port}")
    httpd.shutdown()
    httpd.server_close()


async def test_local_server_listed_internal_passes(server: tuple[str, EgressSettings]) -> None:
    base, settings = server
    resp = await safe_fetch(f"{base}/redirect-ok", settings=settings)
    assert (resp.status_code, resp.content, resp.url) == (200, b"ok", f"{base}/ok")


@pytest.mark.parametrize(
    ("path", "code"),
    [
        ("/redirect-private", ErrorCode.HOST_NOT_ALLOWED),
        ("/redirect-other-port", ErrorCode.HOST_NOT_ALLOWED),
        ("/loop", ErrorCode.TOO_MANY_REDIRECTS),
        ("/big", ErrorCode.RESPONSE_TOO_LARGE),
    ],
)
async def test_local_server_hostile_responses_blocked(
    server: tuple[str, EgressSettings], path: str, code: ErrorCode
) -> None:
    base, settings = server
    with pytest.raises(SafeFetchError) as err:
        await safe_fetch(f"{base}{path}", settings=settings, max_bytes=1024)
    assert err.value.code is code


async def test_local_server_total_timeout(server: tuple[str, EgressSettings]) -> None:
    base, settings = server
    with pytest.raises(SafeFetchError) as err:
        await asyncio.wait_for(
            safe_fetch(f"{base}/slow", settings=settings, total_timeout=0.2), timeout=5
        )
    assert err.value.code is ErrorCode.TIMEOUT


async def test_unlisted_local_server_is_blocked(server: tuple[str, EgressSettings]) -> None:
    base, _ = server
    with pytest.raises(SafeFetchError) as err:
        await safe_fetch(f"{base}/ok", settings=cfg(egress="", internal=""))
    assert err.value.code is ErrorCode.HOST_NOT_ALLOWED


# --- TLS: ca_bundle verifies an internal CA (real handshake on a local server). ---


@pytest.fixture(scope="module")
def tls_server(tmp_path_factory: pytest.TempPathFactory) -> Iterator[tuple[int, Path]]:
    """HTTPS server on 127.0.0.1 with a cert for gis.corp.test signed by a fresh CA.
    Yields (port, CA bundle path)."""
    tmp = tmp_path_factory.mktemp("tls")
    now = datetime.datetime.now(datetime.UTC)
    ca_key, leaf_key = (
        ec.generate_private_key(ec.SECP256R1()),
        ec.generate_private_key(ec.SECP256R1()),
    )
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Test Internal CA")])
    ca = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=1))
        .not_valid_after(now + datetime.timedelta(hours=1))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(False, False, False, False, False, True, True, False, False),
            critical=True,
        )
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), False)
        .sign(ca_key, hashes.SHA256())
    )
    leaf = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "gis.corp.test")]))
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=1))
        .not_valid_after(now + datetime.timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName("gis.corp.test")]), False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), False
        )
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), False)
        .sign(ca_key, hashes.SHA256())
    )
    pem = serialization.Encoding.PEM
    (tmp / "ca.pem").write_bytes(ca.public_bytes(pem))
    (tmp / "leaf.pem").write_bytes(leaf.public_bytes(pem))
    (tmp / "leaf.key").write_bytes(
        leaf_key.private_bytes(pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    )
    ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ctx.load_cert_chain(tmp / "leaf.pem", tmp / "leaf.key")
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield httpd.server_address[1], tmp / "ca.pem"
    httpd.shutdown()
    httpd.server_close()


async def _tls_get(port: int, host: str, ca_bundle: Path | None) -> SafeResponse:
    settings = EgressSettings(
        egress_allowlist="",  # type: ignore[arg-type]
        internal_allowlist=f"{host}:{port}",  # type: ignore[arg-type]
        ca_bundle=ca_bundle,
    )
    resolver, _ = dns(["127.0.0.1"])
    return await safe_fetch(f"https://{host}:{port}/ok", settings=settings, resolver=resolver)


async def test_ca_bundle_verifies_internal_ca(tls_server: tuple[int, Path]) -> None:
    port, ca = tls_server
    resp = await _tls_get(port, "gis.corp.test", ca)
    assert (resp.status_code, resp.content) == (200, b"ok")


async def test_internal_ca_untrusted_without_ca_bundle(tls_server: tuple[int, Path]) -> None:
    port, _ = tls_server
    with pytest.raises(SafeFetchError) as err:
        await _tls_get(port, "gis.corp.test", None)
    assert err.value.code is ErrorCode.UPSTREAM_ERROR


async def test_ca_bundle_still_checks_hostname(tls_server: tuple[int, Path]) -> None:
    port, ca = tls_server
    with pytest.raises(SafeFetchError) as err:
        await _tls_get(port, "other.corp.test", ca)  # pinned to the same IP, wrong name
    assert err.value.code is ErrorCode.UPSTREAM_ERROR


def test_ca_bundle_must_exist(tmp_path: Path) -> None:
    with pytest.raises(ValidationError):
        EgressSettings(ca_bundle=tmp_path / "missing.pem")
    (tmp_path / "junk.pem").write_text("not a certificate")
    with pytest.raises(ValidationError):
        EgressSettings(ca_bundle=tmp_path / "junk.pem")
    assert EgressSettings(ca_bundle="").ca_bundle is None  # type: ignore[arg-type]  # compose passes empty when unset


async def test_form_posts_urlencoded_and_a_redirect_is_never_followed_with_it() -> None:
    """DL-05: OAuth token endpoints. The form (client secret, refresh token) goes to the vetted
    host only; a redirect fails instead of replaying it."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        if request.url.path == "/bounce":
            return httpx.Response(307, headers={"location": "https://api.open-meteo.com/x"})
        return httpx.Response(200, stream=httpx.ByteStream(b"{}"))

    async def public(host: str, port: int) -> list[str]:
        return ["93.184.216.34"]

    kw = {"settings": cfg(), "resolver": public, "transport": httpx.MockTransport(handler)}
    ok = await safe_fetch("https://api.open-meteo.com/token", form={"a": "b c"}, **kw)  # type: ignore[arg-type]
    assert ok.status_code == 200
    assert (seen[0].method, seen[0].content) == ("POST", b"a=b+c")
    assert seen[0].headers["content-type"] == "application/x-www-form-urlencoded"
    with pytest.raises(SafeFetchError) as err:
        await safe_fetch("https://api.open-meteo.com/bounce", form={"a": "b"}, **kw)  # type: ignore[arg-type]
    assert err.value.code is ErrorCode.UPSTREAM_ERROR and len(seen) == 2
