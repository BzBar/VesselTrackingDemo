"""Prometheus /metrics and OpenTelemetry switch (SPEC §5.9, T-402). No Docker."""

import json
import os
import subprocess
import sys
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from opentelemetry import trace
from prometheus_client import REGISTRY
from sqlalchemy.ext.asyncio import create_async_engine
from vtc_api.app import create_app
from vtc_api.net.safe_fetch import ErrorCode, SafeFetchError
from vtc_api.telemetry import setup_tracing


async def test_metrics_served_to_the_internal_scraper_host() -> None:
    app = create_app(make_settings(), probes={})
    # Prometheus sends Host: fastapi:8000, which ALLOWED_HOSTS never lists.
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://fastapi:8000") as c:
        r = await c.get("/metrics")
        other = await c.get("/healthz")
    assert r.status_code == 200
    assert "# TYPE vtc_ws_clients gauge" in r.text
    assert "# TYPE vtc_upstream_errors_total counter" in r.text
    assert other.status_code == 400  # every other path keeps the Host check


def test_safe_fetch_errors_are_counted_by_code() -> None:
    labels = {"code": "timeout"}
    before = REGISTRY.get_sample_value("vtc_upstream_errors_total", labels) or 0.0
    SafeFetchError(ErrorCode.TIMEOUT)
    assert REGISTRY.get_sample_value("vtc_upstream_errors_total", labels) == before + 1


def test_tracing_off_without_otlp_endpoint(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OTEL_EXPORTER_OTLP_ENDPOINT", raising=False)
    engine = create_async_engine("postgresql+asyncpg://vtc:pw@db:5432/vtc")
    assert setup_tracing("vtc-api", engine) is False
    assert isinstance(trace.get_tracer_provider(), trace.ProxyTracerProvider)


# Own interpreter: tracing sets process-global state (tracer provider, httpx patching).
TRACED_FETCH = """
import asyncio, json, httpx
from opentelemetry import trace
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from sqlalchemy.ext.asyncio import create_async_engine
from vtc_api.net.safe_fetch import EgressSettings, safe_fetch
from vtc_api.telemetry import setup_tracing

sent = []

# The instrumentor wraps AsyncHTTPTransport itself, so fake its I/O (patched before it wraps).
async def handle(self, request):
    sent.append(dict(request.headers))
    ok = httpx.Response(200, content=b"ok")
    return httpx.Response(200, stream=ok.stream)  # fresh stream, like a real transport

httpx.AsyncHTTPTransport.handle_async_request = handle
assert setup_tracing("t", create_async_engine("postgresql+asyncpg://u:p@db/x"))
spans = InMemorySpanExporter()
trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(spans))

async def resolve(host, port):
    return ["93.184.216.34"]

async def main():
    with trace.get_tracer("t").start_as_current_span("parent"):
        await safe_fetch(
            "https://api.open-meteo.com/v1/x?apikey=s3cr3t-key&lat=1",
            settings=EgressSettings(egress_allowlist="api.open-meteo.com"),
            resolver=resolve,
        )

asyncio.run(main())
attrs = [dict(s.attributes or {}) for s in spans.get_finished_spans()]
print(json.dumps({"attrs": attrs, "sent": sent}, default=str))
"""


def _run_traced(script: str) -> dict[str, Any]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("OTEL_")}
    env |= {"OTEL_EXPORTER_OTLP_ENDPOINT": "http://127.0.0.1:9", "OTEL_EXPORTER_OTLP_TIMEOUT": "1"}
    env["PYTHONPATH"] = os.pathsep.join([os.path.dirname(__file__), env.get("PYTHONPATH", "")])
    run = subprocess.run(
        [sys.executable, "-c", script], env=env, capture_output=True, text=True, timeout=60
    )
    assert run.returncode == 0, run.stderr
    out: dict[str, Any] = json.loads(run.stdout.strip().splitlines()[-1])
    return out


TRACED_REQUEST = """
import asyncio, json, httpx
from api_settings import make_settings
from opentelemetry import trace
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from vtc_api.app import create_app

app = create_app(make_settings(), probes={})  # tracing on: OTEL_EXPORTER_OTLP_ENDPOINT is set
spans = InMemorySpanExporter()
trace.get_tracer_provider().add_span_processor(SimpleSpanProcessor(spans))
incoming = "0af7651916cd43dd8448eb211c80319c"

async def main():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://vtc.test") as c:
        tp = f"00-{incoming}-b7ad6b7169203331-01"
        r = await c.get("/api/v1/auth/me", headers={"traceparent": tp})
    return r.status_code

status = asyncio.run(main())
ids = [format(s.context.trace_id, "032x") for s in spans.get_finished_spans()]
print(json.dumps({"status": status, "ids": ids, "incoming": incoming}))
"""


def test_traced_inbound_request_works_and_ignores_client_trace_id() -> None:
    out = _run_traced(TRACED_REQUEST)
    assert out["status"] == 401  # reaches the route (not signed in), not a 500
    assert out["ids"], "the inbound request is still traced"
    assert out["incoming"] not in out["ids"]  # clients cannot steer our trace ids


def test_traced_fetch_keeps_query_and_trace_context_private() -> None:
    out = _run_traced(TRACED_FETCH)
    client = [a for a in out["attrs"] if "url.full" in a or "http.url" in a]
    assert client, out["attrs"]  # the outbound call is still traced
    assert "s3cr3t-key" not in json.dumps(out["attrs"])
    assert "apikey" not in json.dumps(client)
    assert out["sent"] and not any(
        h in sent for sent in out["sent"] for h in ("traceparent", "tracestate", "baggage")
    )
