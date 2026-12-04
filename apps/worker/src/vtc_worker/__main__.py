"""Entrypoint: `python -m vtc_worker` (compose `worker` service) or the `vtc-worker` script."""

import asyncio
import signal

from vtc_api.app import configure_logging

from vtc_worker.app import Worker
from vtc_worker.settings import load_settings


async def serve() -> None:
    settings, egress = load_settings()
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    await Worker(settings, egress).run(stop)


def main() -> None:
    configure_logging()
    asyncio.run(serve())


if __name__ == "__main__":
    main()
