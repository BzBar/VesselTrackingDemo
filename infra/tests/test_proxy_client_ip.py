"""Client IP seen by FastAPI cannot be spoofed (rate limits, lockout and audit key on it).

nginx renders X-Forwarded-For from the fastapi location; uvicorn (--forwarded-allow-ips '*')
then takes its leftmost entry. Only the proxy may share a network with fastapi.
"""

import re
from pathlib import Path

import httpx
import yaml
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import PlainTextResponse
from starlette.routing import Route
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

COMPOSE = Path(__file__).parents[1] / "compose"
REAL_CLIENT = "203.0.113.7"
PROXY_IP = "172.30.0.2"


def fastapi_xff_directive() -> str:
    conf = (COMPOSE / "proxy" / "default.conf").read_text()
    block = re.search(r"location ~ \^/\(api/v1/[^{]*\{(.*?)\}", conf, re.DOTALL)
    assert block, "fastapi location not found"
    values = re.findall(r"proxy_set_header\s+X-Forwarded-For\s+(\S+);", block.group(1))
    assert len(values) == 1
    return values[0]


def nginx_forwarded_for(directive: str, client_header: str) -> str:
    """What nginx sends upstream for each variable it supports here."""
    return {
        "$remote_addr": REAL_CLIENT,
        "$proxy_add_x_forwarded_for": f"{client_header}, {REAL_CLIENT}",
    }[directive]


async def test_client_supplied_forwarded_for_does_not_change_app_ip() -> None:
    async def whoami(request: Request) -> PlainTextResponse:
        return PlainTextResponse(request.client.host if request.client else "")

    app = ProxyHeadersMiddleware(Starlette(routes=[Route("/", whoami)]), trusted_hosts="*")
    # uvicorn and httpx type ASGI apps differently; the runtime contract is the same.
    transport = httpx.ASGITransport(app=app, client=(PROXY_IP, 40000))  # type: ignore[arg-type]
    forwarded = nginx_forwarded_for(fastapi_xff_directive(), "6.6.6.6")
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.get("/", headers={"X-Forwarded-For": forwarded})
    assert r.text == REAL_CLIENT


def test_only_proxy_shares_a_network_with_fastapi_besides_postgres_and_redis() -> None:
    services = yaml.safe_load((COMPOSE / "compose.yml").read_text())["services"]

    def networks(name: str) -> set[str]:
        return set(services[name].get("networks", ["default"]))

    fastapi = networks("fastapi")
    assert "default" not in fastapi
    neighbours = {n for n in services if n != "fastapi" and networks(n) & fastapi}
    assert neighbours == {"proxy", "postgres", "redis"}
    # The proxy reaches fastapi only over the network no other app container joins.
    assert {n for n in services if networks(n) & networks("proxy") & fastapi} == {
        "proxy",
        "fastapi",
    }


def test_non_v1_api_paths_are_404_not_web() -> None:
    conf = (COMPOSE / "proxy" / "default.conf").read_text()
    for location in ("location = /api {", "location /api/ {"):
        block = conf.split(location, 1)[1].split("}", 1)[0]
        assert "return 404;" in block, location


def test_metrics_is_never_proxied_to_fastapi() -> None:
    conf = (COMPOSE / "proxy" / "default.conf").read_text()
    fastapi = re.search(r"location ~ (\S+) \{", conf)
    assert fastapi and not re.search(fastapi.group(1), "/metrics")
    block = conf.split("location = /metrics {", 1)[1].split("}", 1)[0]
    assert "return 404;" in block
