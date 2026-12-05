"""ais_nmea / adsb_sbs receiver adapters (T-204): golden decodes of recorded sample streams, and
the adapters against local TCP/UDP replay servers on 127.0.0.1 (no Docker, tiny backoff)."""

import asyncio
import socket
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from typing import Any

import pytest
from structlog.testing import capture_logs
from test_supervisor import source
from vtc_api.net.safe_fetch import EgressSettings, Resolver, SafeFetchError, system_resolve
from vtc_domain.models import NormalizedTrack
from vtc_worker.adapters import AdapterContext, Source, TrackQueue
from vtc_worker.receivers import AisDecoder, AisNmeaAdapter, SbsAdapter, SbsDecoder

FIXTURES = Path(__file__).with_name("fixtures")
AIS_LINES = (FIXTURES / "ais_sample.nmea").read_bytes().splitlines()
SBS_LINES = (FIXTURES / "sbs_sample.csv").read_bytes().splitlines()
SHOWN = ("identifier", "domain", "lat", "lon", "speed_kts", "heading_deg", "altitude_ft")
TEXT = ("callsign", "name", "nav_status", "destination")


def view(batch: list[NormalizedTrack]) -> list[tuple[Any, ...]]:
    return [tuple(getattr(t, f) for f in SHOWN + TEXT) for t in batch]


AIS_EXPECTED = [
    ("567000001", "vessel", 13.1, 100.8, 12.3, 214.0, None,
     "HSAB1", "SIAM STAR", "Under way using engine", "LAEM CHABANG"),  # type 1 + multipart type 5
    ("567000002", "vessel", 12.5, 101.2, 6.0, 90.0, None,
     "HSCD2", "PATTAYA ONE", None, None),  # type 18 (heading 511: course) + 24A + 24B
    ("567000003", "vessel", 7.9, 98.4, 0.0, None, None,
     None, "PHUKET DIVER", None, None),  # type 19, course 360 and heading 511 unknown
]  # fmt: skip
SBS_EXPECTED = [
    ("8851aa", "helicopter", 13.69, 100.75, 450.0, 275.5, 35000.0,
     "THA661", "THA661", "Airborne, squawk 7700", None),  # MSG 1 + 3 + 4 + 6
    ("8851bb", "helicopter", 13.91, 100.6, 12.0, 90.0, 0.0,
     "8851BB", "8851BB", "On ground", None),  # MSG 2 surface position, no callsign
]  # fmt: skip


def test_ais_sample_decodes_to_expected_tracks() -> None:
    decoder = AisDecoder("src")
    for line in AIS_LINES:
        decoder.feed(line, 0.0)
    # 567000004 / 567000009 have no position (n/a, truncated payload): not emitted; the short
    # type 3 with a valid checksum has an 8-digit MMSI: a bad line
    assert view(decoder.flush(0.0)) == AIS_EXPECTED
    assert (decoder.lines, decoder.msgs, decoder.bad_checksum, decoder.bad_lines) == (15, 8, 1, 5)
    assert decoder.flush(0.0) == []  # only positions reported since the last flush


def test_ais_multipart_needs_every_fragment_in_time() -> None:
    part1, part2 = AIS_LINES[1], AIS_LINES[3]
    decoder = AisDecoder("src")
    decoder.feed(AIS_LINES[0], 0.0)
    decoder.feed(part1, 0.0)
    decoder.feed(part2, 60.0)  # too late: part 1 expired, so this one is an orphan
    assert decoder.flush(60.0)[0].name is None
    assert decoder.bad_lines == 1


def test_sbs_sample_decodes_to_expected_tracks_and_expires_stale_aircraft() -> None:
    decoder = SbsDecoder("src")
    for line in SBS_LINES:
        decoder.feed(line, 0.0)
    assert view(decoder.flush(0.0)) == SBS_EXPECTED  # 8851cc has no position: not emitted
    assert (decoder.lines, decoder.msgs, decoder.bad_checksum, decoder.bad_lines) == (11, 6, 0, 5)
    decoder.feed(SBS_LINES[1], 50.0)  # 8851aa heard again, 8851bb silent
    assert [t.identifier for t in decoder.flush(100.0)] == ["8851aa"]
    assert set(decoder.states) == {"8851aa"}  # the rest expired after 60 s


async def settle(until: Callable[[], bool], timeout: float = 3.0) -> None:
    """Real sockets and flush timers: poll in wall time, not event-loop steps."""
    async with asyncio.timeout(timeout):
        while not until():
            await asyncio.sleep(0.005)


def receiver(kind: str, at: int, **config: Any) -> Source:
    cfg = {"host": "127.0.0.1", "port": at, "flush_interval_s": 0.1} | config
    return source(kind, config=cfg)


def egress(port: int) -> EgressSettings:
    return EgressSettings(internal_allowlist=[f"127.0.0.1:{port}"])


async def collect(queue: TrackQueue, n: int, timeout: float = 3.0) -> dict[str, NormalizedTrack]:
    """Latest track per identifier from every batch, until n identifiers or the timeout."""
    out: dict[str, NormalizedTrack] = {}
    with suppress(TimeoutError):
        async with asyncio.timeout(timeout):
            while len(out) < n:
                out |= {t.identifier: t for t in await queue.get()}
    return out


async def replay(*sessions: bytes) -> tuple[asyncio.Server, int, list[int]]:
    """TCP server: connection N writes sessions[N] and hangs up (the receiver restarting)."""
    served: list[int] = []

    async def handle(_: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        served.append(len(served))
        writer.write(sessions[min(len(served), len(sessions)) - 1])
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    return server, server.sockets[0].getsockname()[1], served


async def test_ais_tcp_survives_receiver_disconnect_and_reconnects() -> None:
    # The receiver hangs up between the two fragments of the type 5 message; an overlong line
    # follows the reconnect, and a last type 1 report re-emits the vessel with its static data.
    first = b"\r\n".join(AIS_LINES[:2]) + b"\r\n"
    second = b"\r\n".join([b"x" * 10_000, *AIS_LINES[2:], AIS_LINES[0]]) + b"\r\n"
    server, port, served = await replay(first, second, b"")
    queue = TrackQueue(100)
    ctx = AdapterContext(receiver("ais_nmea", port), queue, egress(port))
    adapter = AisNmeaAdapter(backoff_base_s=0.01, metrics_interval_s=0.1)
    with capture_logs() as logs:
        task = asyncio.create_task(adapter.run(ctx))
        # stats are logged right after a flush: everything counted has been emitted
        await settle(lambda: any(e.get("msgs") == 9 for e in logs))
    assert not task.done()  # truncated valid-checksum sentences did not end the run
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    server.close()
    got: dict[str, NormalizedTrack] = {}
    while not queue.empty():
        got |= {t.identifier: t for t in queue.get_nowait()}
    assert len(served) >= 2  # reconnected
    assert view(sorted(got.values(), key=lambda t: t.identifier)) == AIS_EXPECTED
    stats = next(e for e in logs if e.get("msgs") == 9)
    assert stats["bad_checksum"] == 1 and stats["bad_lines"] == 6  # + the overlong line
    assert {"receiver_disconnected", "receiver_connected"} <= {e["event"] for e in logs}


async def test_sbs_tcp_emits_batches_per_flush_interval() -> None:
    server, port, _ = await replay(b"\r\n".join(SBS_LINES) + b"\r\n")
    queue = TrackQueue(100)
    task = asyncio.create_task(
        SbsAdapter(backoff_base_s=0.01).run(
            AdapterContext(receiver("adsb_sbs", port), queue, egress(port))
        )
    )
    await settle(lambda: queue.qsize() >= 1)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    server.close()
    assert view(queue.get_nowait()) == SBS_EXPECTED  # one batch, not one per message


async def test_host_not_on_internal_allowlist_is_refused_without_connecting() -> None:
    server, port, served = await replay(b"")
    resolved: list[str] = []

    async def resolver(host: str, port: int) -> list[str]:
        resolved.append(host)
        return ["127.0.0.1"]

    src = receiver("ais_nmea", port, host="receiver.internal")
    ctx = AdapterContext(src, TrackQueue(1), EgressSettings(internal_allowlist=["other:1"]))
    with pytest.raises(SafeFetchError, match="host_not_allowed"):
        await AisNmeaAdapter(resolver=resolver).run(ctx)
    server.close()
    assert served == [] and resolved == []


async def test_receiver_name_resolving_to_metadata_is_refused_without_connecting() -> None:
    server, port, served = await replay(b"")

    async def metadata(host: str, port: int) -> list[str]:
        return ["169.254.169.254"]

    src = receiver("ais_nmea", port, host="receiver.internal")
    allow = EgressSettings(internal_allowlist=[f"receiver.internal:{port}"])
    with pytest.raises(SafeFetchError, match="blocked_address"):
        await AisNmeaAdapter(resolver=metadata).run(AdapterContext(src, TrackQueue(1), allow))
    server.close()
    assert served == []


async def test_connect_goes_to_the_vetted_ip_once_per_connection() -> None:
    """receiver.internal exists only in this resolver: connecting by name would fail."""
    server, port, served = await replay(b"\r\n".join(SBS_LINES) + b"\r\n")
    asked: list[str] = []

    async def resolver(host: str, port: int) -> list[str]:
        asked.append(host)
        return ["127.0.0.1"]

    queue = TrackQueue(100)
    src = receiver("adsb_sbs", port, host="receiver.internal")
    allow = EgressSettings(internal_allowlist=[f"receiver.internal:{port}"])
    task = asyncio.create_task(SbsAdapter(resolver=resolver).run(AdapterContext(src, queue, allow)))
    got = await collect(queue, 2)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    server.close()
    assert sorted(got) == ["8851aa", "8851bb"]
    assert set(asked) == {"receiver.internal"} and served
    assert len(asked) - len(served) in (0, 1)  # one lookup per connect (+1 if cancelled between)


@pytest.mark.parametrize(
    ("config", "message"),
    [
        ({"transport": "udp"}, "udp is only for ais_nmea"),
        ({"apikey": "x"}, "Extra inputs are not permitted"),
        ({"port": 0}, "greater than or equal to 1"),
    ],
)
async def test_bad_config_fails_before_any_connection(config: dict[str, Any], message: str) -> None:
    server, port, served = await replay(b"")
    ctx = AdapterContext(receiver("adsb_sbs", port, **config), TrackQueue(1), egress(port))
    with pytest.raises(ValueError, match=message):
        await SbsAdapter().run(ctx)
    server.close()
    assert served == []


def free_udp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


async def elsewhere(host: str, port: int) -> list[str]:
    return ["10.9.9.9"]


@pytest.mark.parametrize(
    ("host", "resolver", "expected"),
    [("127.0.0.1", system_resolve, 3), ("receiver.internal", elsewhere, 0)],
)
async def test_ais_udp_accepts_datagrams_only_from_the_receiver(
    host: str, resolver: Resolver, expected: int
) -> None:
    port = free_udp_port()
    queue = TrackQueue(100)
    src = receiver("ais_nmea", port, transport="udp", host=host)
    allow = EgressSettings(internal_allowlist=[f"{host}:{port}"])
    task = asyncio.create_task(
        AisNmeaAdapter(resolver=resolver).run(AdapterContext(src, queue, allow))
    )
    await asyncio.sleep(0.05)  # bound
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.sendto(b"\n".join(AIS_LINES), ("127.0.0.1", port))
    got = await collect(queue, 3, timeout=0.5)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert len(got) == expected
