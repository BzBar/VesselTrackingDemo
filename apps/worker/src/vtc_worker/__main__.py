"""Entrypoint: `python -m vtc_worker` (compose `worker` service) or the `vtc-worker` script."""

import asyncio
import signal

from prometheus_client import start_http_server
from vtc_api.app import configure_logging
from vtc_api.telemetry import setup_tracing

from vtc_worker.app import Worker
from vtc_worker.settings import load_settings


async def serve() -> None:
    settings, egress = load_settings()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    if settings.worker_metrics_port:
        start_http_server(settings.worker_metrics_port)
    worker = Worker(settings, egress)
    setup_tracing("vtc-worker", worker.engine)
    await worker.run(stop)


def main() -> None:
    configure_logging()
    asyncio.run(serve())


if __name__ == "__main__":
    main()
