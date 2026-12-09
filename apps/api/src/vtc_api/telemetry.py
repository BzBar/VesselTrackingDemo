"""OpenTelemetry traces (SPEC §5.9, T-402) for the api and the worker: FastAPI, httpx, SQLAlchemy,
redis. Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set (compose `observability` profile), so tests
and dev without a collector are unaffected. The SDK reads that and every other OTEL_* var itself."""

import os
from typing import Any

import httpx
from fastapi import FastAPI
from opentelemetry import trace
from opentelemetry.context import Context, get_current
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
from opentelemetry.instrumentation.redis import RedisInstrumentor
from opentelemetry.instrumentation.sqlalchemy import SQLAlchemyInstrumentor
from opentelemetry.propagate import set_global_textmap
from opentelemetry.propagators.textmap import (
    CarrierT,
    Getter,
    Setter,
    TextMapPropagator,
    default_getter,
    default_setter,
)
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from sqlalchemy.ext.asyncio import AsyncEngine

URL_ATTRIBUTES = ("url.full", "http.url")  # new / old HTTP semantic conventions


async def _strip_query(span: trace.Span, request: Any) -> None:
    """Outbound spans keep scheme://host/path only: queries may carry API keys (same rule as
    safe_fetch's logs). The instrumentor sets the full URL before calling this hook."""
    safe = str(httpx.URL(str(request.url)).copy_with(query=None, fragment=None))
    for key in URL_ATTRIBUTES:
        if key in (getattr(span, "attributes", None) or {}):
            span.set_attribute(key, safe)


class _NoPropagation(TextMapPropagator):
    """No trace context in or out. Unlike an empty CompositePropagator, extract() never returns
    None: the ASGI instrumentation passes context=None and would crash every traced request."""

    def extract(
        self,
        carrier: CarrierT,
        context: Context | None = None,
        getter: Getter[CarrierT] = default_getter,
    ) -> Context:
        return context if context is not None else get_current()

    def inject(
        self,
        carrier: CarrierT,
        context: Context | None = None,
        setter: Setter[CarrierT] = default_setter,
    ) -> None:
        return None

    @property
    def fields(self) -> set[str]:
        return set()


def setup_tracing(service: str, engine: AsyncEngine, app: FastAPI | None = None) -> bool:
    """Once per process. Returns whether tracing is on."""
    if not os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
        return False
    provider = TracerProvider(resource=Resource.create({"service.name": service}))
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    trace.set_tracer_provider(provider)
    # No trace context in or out: third-party feeds get no traceparent, and clients cannot
    # steer our trace ids. Each service's spans still nest within the process.
    set_global_textmap(_NoPropagation())
    # BaseInstrumentor.__new__ is untyped upstream.
    HTTPXClientInstrumentor().instrument(async_request_hook=_strip_query)  # type: ignore[no-untyped-call]
    RedisInstrumentor().instrument()  # type: ignore[no-untyped-call]
    SQLAlchemyInstrumentor().instrument(engine=engine.sync_engine)  # type: ignore[no-untyped-call]
    if app is not None:
        FastAPIInstrumentor.instrument_app(app, excluded_urls="healthz,readyz,metrics")
    return True
