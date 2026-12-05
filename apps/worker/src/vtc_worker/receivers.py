"""Own receiver stream adapters (T-204): `ais_nmea` (NMEA 0183 !AIVDM/!AIVDO over a TCP client or
a UDP listener, decoded with pyais) and `adsb_sbs` (SBS-1 BaseStation CSV, usually port 30003,
over TCP). Highest fusion tier (adapters.FUSION_TIER).

config: {"host", "port", "transport": "tcp" | "udp" (ais_nmea only), "flush_interval_s"}.
host:port must be on INTERNAL_ALLOWLIST: vet_internal() checks it and the DNS answers before
every connect, and the socket goes to the vetted IP. UDP binds `port` on all interfaces and
accepts datagrams only from the vetted receiver IP.

Lines are capped at MAX_LINE and every buffer is bounded, so a hostile or broken stream cannot
grow memory. Reports merge per MMSI / ICAO24 (static data with position); every
flush_interval_s one batch holds each target whose position arrived since the last flush.
A dropped TCP connection reconnects here (exponential backoff with jitter, capped) so the
merged state and half-assembled multipart messages survive it; allowlist and DNS refusals raise
to the supervisor instead.
"""

import asyncio
import ipaddress
import math
import random
import re
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Literal

import structlog
from pyais.messages import (
    AISSentence,
    MessageType1,
    MessageType2,
    MessageType3,
    MessageType5,
    MessageType18,
    MessageType19,
    MessageType24PartA,
    MessageType24PartB,
)
from pydantic import BaseModel, ConfigDict, Field
from vtc_api.net.safe_fetch import EgressSettings, Resolver, system_resolve, vet_internal
from vtc_domain.models import AssetDomain, NormalizedTrack

from vtc_worker.adapters import AdapterContext, Batch

log = structlog.get_logger("vtc_worker.receivers")
MAX_LINE = 1024  # NMEA sentences are <= 82 chars, SBS lines ~150
READ_CHUNK = 64 * 1024
MAX_TARGETS = 10_000  # merged states per source; least recently heard is dropped first
MAX_PENDING = 64  # multipart messages being assembled
MULTIPART_TIMEOUT_S = 10.0
CONNECT_TIMEOUT_S = 5.0
IDLE_TIMEOUT_S = 300.0  # silent TCP stream: reconnect (half-open connections never EOF)
TRACK_FIELDS = set(NormalizedTrack.model_fields) - {"source_id", "domain", "identifier"}
# ITU-R M.1371 navigational status; 9, 10, 13 reserved and 15 "not defined" stay unknown.
NAV_STATUS = {
    0: "Under way using engine", 1: "At anchor", 2: "Not under command",
    3: "Restricted manoeuvrability", 4: "Constrained by her draught", 5: "Moored",
    6: "Aground", 7: "Engaged in fishing", 8: "Under way sailing", 11: "Towing astern",
    12: "Pushing ahead or towing alongside", 14: "AIS-SART active",
}  # fmt: skip
SBS_TYPES = set("12345678")
ICAO24 = re.compile(r"~?[0-9a-fA-F]{6}")  # `~`: dump1090's non-ICAO (TIS-B) addresses
SQUAWK = re.compile(r"[0-7]{4}")


class ReceiverConfig(BaseModel):
    """data_sources.config of `ais_nmea` / `adsb_sbs`."""

    model_config = ConfigDict(extra="forbid")
    host: str = Field(min_length=1, max_length=253)
    port: int = Field(ge=1, le=65535)
    transport: Literal["tcp", "udp"] = "tcp"
    flush_interval_s: float = Field(default=1.0, ge=0.1, le=10)


class ReceiverError(Exception):
    """Health text: a code only."""


class Decoder:
    """Line in, merged targets out. Not thread-safe: fed and flushed on the event loop."""

    domain: AssetDomain
    expire_after_s: float  # a target silent this long is forgotten

    def __init__(self, source_id: str) -> None:
        self.source_id = source_id
        self.states: dict[str, dict[str, Any]] = {}  # insertion order = least recently heard
        self.dirty: set[str] = set()  # position since the last flush
        self.lines = self.msgs = self.bad_checksum = self.bad_lines = self.foreign = 0

    def feed(self, line: bytes, now: float) -> None:
        line = line.strip()
        if not line:
            return
        self.lines += 1
        if len(line) > MAX_LINE:
            self.bad_lines += 1
        else:
            self.parse(line, now)

    def parse(self, line: bytes, now: float) -> None:
        raise NotImplementedError

    def update(self, ident: str, now: float, fields: dict[str, Any]) -> dict[str, Any]:
        state = self.states.pop(ident, None)
        if state is None:
            state = {}
            if len(self.states) >= MAX_TARGETS:
                oldest = next(iter(self.states))
                del self.states[oldest]
                self.dirty.discard(oldest)
        state.update(fields, heard=now)
        if "lat" in fields:
            state["ts"] = datetime.now(UTC)
            self.dirty.add(ident)
        self.states[ident] = state
        return state

    def flush(self, now: float) -> Batch:
        while self.states:
            ident, state = next(iter(self.states.items()))
            if state["heard"] >= now - self.expire_after_s:
                break
            del self.states[ident]
            self.dirty.discard(ident)
        batch = [self.track(i, self.states[i]) for i in sorted(self.dirty)]
        self.dirty.clear()
        return batch

    def track(self, ident: str, state: dict[str, Any]) -> NormalizedTrack:
        fields = {k: v for k, v in state.items() if k in TRACK_FIELDS}
        return NormalizedTrack(
            source_id=self.source_id, domain=self.domain, identifier=ident, **fields
        )


def _text(value: object) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


class AisDecoder(Decoder):
    domain = "vessel"
    expire_after_s = 900.0  # class A static data comes every 6 min

    def __init__(self, source_id: str) -> None:
        super().__init__(source_id)
        # (seq id, channel, fragment count) -> (first fragment time, fragments by number)
        self.pending: dict[tuple[int | None, str, int], tuple[float, dict[int, AISSentence]]] = {}

    def parse(self, line: bytes, now: float) -> None:
        # shortcut: tag blocks and other talkers (!BSVDM...) count as bad lines; add them when a
        # receiver sends them.
        if not line.startswith((b"!AIVDM", b"!AIVDO")):
            self.bad_lines += 1
            return
        try:
            part = AISSentence(line)
        except Exception:  # pyais raises assorted types on malformed sentences
            self.bad_lines += 1
            return
        if not part.is_valid:
            self.bad_checksum += 1
            return
        sentence = self.assemble(part, now) if part.is_multi else part
        if sentence is None:
            return
        try:  # truncated payloads decode with None fields: one bad line, never a dead run
            merged = self.fields(sentence.decode())
        except Exception:
            self.bad_lines += 1
            return
        self.msgs += 1
        if merged:
            self.update(merged[0], now, merged[1])

    def assemble(self, part: AISSentence, now: float) -> AISSentence | None:
        """Fragments arrive in order on one channel; a missing or late one drops the message."""
        while self.pending:
            key, (started, _) = next(iter(self.pending.items()))
            if started >= now - MULTIPART_TIMEOUT_S:
                break
            del self.pending[key]
        key = (part.seq_id, part.channel, part.frag_cnt)
        if part.frag_num == 1:
            self.pending.pop(key, None)
            if len(self.pending) >= MAX_PENDING:
                del self.pending[next(iter(self.pending))]
            self.pending[key] = (now, {1: part})
        elif key in self.pending and part.frag_num - 1 in self.pending[key][1]:
            self.pending[key][1][part.frag_num] = part
        else:
            self.bad_lines += 1  # orphan fragment
            return None
        parts = self.pending[key][1]
        if len(parts) < part.frag_cnt:
            return None
        del self.pending[key]
        return AISSentence.assemble_from_iterable([parts[n] for n in sorted(parts)])

    def fields(self, msg: Any) -> tuple[str, dict[str, Any]] | None:
        """(MMSI, merged fields), None if nothing to merge. Raises ValueError on a bad MMSI."""
        if not 100_000_000 <= msg.mmsi <= 999_999_999:  # 9 digits; anything else is noise
            raise ValueError("mmsi")
        fields: dict[str, Any] = {}
        if isinstance(
            msg, MessageType1 | MessageType2 | MessageType3 | MessageType18 | MessageType19
        ):
            lat, lon = msg.lat, msg.lon
            if lat is not None and lon is not None and abs(lat) <= 90 and abs(lon) <= 180:
                heading = msg.heading if msg.heading < 360 else msg.course  # 511: not available
                fields |= {
                    "lat": msg.lat,
                    "lon": msg.lon,
                    "speed_kts": msg.speed if msg.speed < 102.3 else None,  # 102.3: n/a
                    "heading_deg": float(heading) if heading < 360 else None,
                }
            if not isinstance(msg, MessageType18 | MessageType19):
                fields["nav_status"] = NAV_STATUS.get(int(msg.status))
        if isinstance(msg, MessageType5):
            fields |= {"callsign": _text(msg.callsign), "destination": _text(msg.destination)}
        if isinstance(msg, MessageType5 | MessageType19 | MessageType24PartA):
            fields["name"] = _text(msg.shipname)
        if isinstance(msg, MessageType24PartB):
            fields["callsign"] = _text(msg.callsign)
        # shortcut: ship type and dimensions (5/19/24) are dropped: NormalizedTrack has no field.
        return (str(msg.mmsi), fields) if fields else None


class SbsDecoder(Decoder):
    """MSG,<1-8>,...: hex ident [4], callsign [10], altitude ft [11], ground speed kt [12],
    track [13], lat [14], lon [15], squawk [17], on ground [21] (-1 = yes)."""

    domain = "helicopter"
    expire_after_s = 60.0

    def parse(self, line: bytes, now: float) -> None:
        f = line.decode("ascii", "replace").split(",")
        if len(f) < 22 or f[0] != "MSG" or f[1] not in SBS_TYPES or not ICAO24.fullmatch(f[4]):
            self.bad_lines += 1
            return
        squawk, ground = f[17].strip(), f[21].strip()
        try:
            alt, speed, track, lat, lon = (float(f[i]) if f[i] else None for i in range(11, 16))
        except ValueError:
            self.bad_lines += 1
            return
        if (
            any(v is not None and not math.isfinite(v) for v in (alt, speed, track, lat, lon))
            or (lat is None) != (lon is None)
            or (lat is not None and lon is not None and not (abs(lat) <= 90 and abs(lon) <= 180))
            or (squawk and not SQUAWK.fullmatch(squawk))
            or ground not in ("", "0", "1", "-1")
        ):
            self.bad_lines += 1
            return
        self.msgs += 1
        named = {
            "callsign": f[10].strip() or None, "altitude_ft": alt, "speed_kts": speed,
            "heading_deg": track, "lat": lat, "lon": lon, "squawk": squawk or None,
            "on_ground": ground != "0" if ground else None,
        }  # fmt: skip
        state = self.update(f[4].lower(), now, {k: v for k, v in named.items() if v is not None})
        status = {True: ["On ground"], False: ["Airborne"], None: []}[state.get("on_ground")]
        if state.get("squawk"):
            status.append(f"squawk {state['squawk']}")
        state["nav_status"] = ", ".join(status) or None

    def track(self, ident: str, state: dict[str, Any]) -> NormalizedTrack:
        callsign = state.get("callsign") or ident.upper()  # same fallback as normalize_opensky
        return super().track(ident, state | {"callsign": callsign, "name": callsign})


class ReceiverAdapter:
    kind: str
    decoder: Callable[[str], Decoder]

    def __init__(
        self,
        *,
        resolver: Resolver = system_resolve,
        backoff_base_s: float = 1.0,
        backoff_cap_s: float = 60.0,
        jitter: Callable[[], float] = random.random,
        metrics_interval_s: float = 60.0,
    ) -> None:
        self._resolver, self._jitter = resolver, jitter
        self._base, self._cap, self._metrics_s = backoff_base_s, backoff_cap_s, metrics_interval_s

    async def run(self, ctx: AdapterContext) -> None:
        cfg = ReceiverConfig.model_validate(ctx.source.config)
        if cfg.transport == "udp" and self.kind != "ais_nmea":
            raise ValueError("udp is only for ais_nmea")
        decoder = self.decoder(str(ctx.source.id))
        flusher = asyncio.create_task(self._flush(ctx, decoder, cfg.flush_interval_s))
        try:
            if cfg.transport == "udp":
                await self._udp(ctx, cfg, decoder)
            else:
                await self._tcp(ctx, cfg, decoder)
        finally:
            flusher.cancel()
            await asyncio.gather(flusher, return_exceptions=True)

    async def _vet(self, ctx: AdapterContext, cfg: ReceiverConfig) -> str:
        return await vet_internal(
            cfg.host, cfg.port, ctx.egress or EgressSettings(), self._resolver
        )

    async def _tcp(self, ctx: AdapterContext, cfg: ReceiverConfig, decoder: Decoder) -> None:
        failures = 0
        while True:
            ip = await self._vet(ctx, cfg)  # every connect: no stale or rebound DNS answer
            before = decoder.lines
            try:
                async with asyncio.timeout(CONNECT_TIMEOUT_S):
                    reader, writer = await asyncio.open_connection(ip, cfg.port, limit=READ_CHUNK)
            except (OSError, TimeoutError) as exc:
                error = type(exc).__name__
            else:
                log.info("receiver_connected", source=ctx.source.alias)
                try:
                    await self._read(reader, decoder)
                    error = "eof"
                except (OSError, TimeoutError) as exc:
                    error = type(exc).__name__
                finally:
                    writer.close()
            failures = 1 if decoder.lines != before else failures + 1  # data resets the backoff
            delay = min(self._cap, self._base * 2 ** (failures - 1)) * (0.5 + self._jitter() / 2)
            log.warning(
                "receiver_disconnected", source=ctx.source.alias, error=error,
                retry_in=round(delay, 2),
            )  # fmt: skip
            await asyncio.sleep(delay)

    @staticmethod
    async def _read(reader: asyncio.StreamReader, decoder: Decoder) -> None:
        """Split lines ourselves: buffered data stays under MAX_LINE + READ_CHUNK."""
        rest, skipping = b"", False
        while True:
            async with asyncio.timeout(IDLE_TIMEOUT_S):
                chunk = await reader.read(READ_CHUNK)
            if not chunk:
                return
            *lines, rest = (rest + chunk).split(b"\n")
            now = time.monotonic()
            for line in lines:
                if skipping:  # tail of an overlong line, already counted
                    skipping = False
                else:
                    decoder.feed(line, now)
            if len(rest) > MAX_LINE:
                if not skipping:
                    decoder.feed(rest, now)  # counted as a bad line
                rest, skipping = b"", True

    async def _udp(self, ctx: AdapterContext, cfg: ReceiverConfig, decoder: Decoder) -> None:
        sender = ipaddress.ip_address(await self._vet(ctx, cfg))
        loop = asyncio.get_running_loop()
        closed: asyncio.Future[None] = loop.create_future()

        class Listener(asyncio.DatagramProtocol):
            def datagram_received(self, data: bytes, addr: tuple[str | Any, int]) -> None:
                if ipaddress.ip_address(addr[0]) != sender:
                    decoder.foreign += 1
                    return
                now = time.monotonic()
                for line in data.split(b"\n"):
                    decoder.feed(line, now)

            def error_received(self, exc: Exception) -> None:
                log.warning("receiver_udp_error", source=ctx.source.alias, error=type(exc).__name__)

            def connection_lost(self, exc: Exception | None) -> None:
                if not closed.done():
                    closed.set_result(None)

        bind = "::" if sender.version == 6 else "0.0.0.0"  # datagrams are filtered by sender
        transport, _ = await loop.create_datagram_endpoint(Listener, local_addr=(bind, cfg.port))
        log.info("receiver_listening", source=ctx.source.alias, port=cfg.port)
        try:
            await closed
            raise ReceiverError("udp_socket_closed")
        finally:
            transport.close()

    async def _flush(self, ctx: AdapterContext, decoder: Decoder, interval: float) -> None:
        seen, logged_at, logged_msgs = 0, time.monotonic(), 0
        while True:
            await asyncio.sleep(interval)
            now = time.monotonic()
            batch = decoder.flush(now)
            if batch or decoder.lines != seen:  # healthy while data flows, positions or not
                seen = decoder.lines
                ctx.emit(batch)
            if now - logged_at >= self._metrics_s:
                log.info(
                    "receiver_stats", source=ctx.source.alias,
                    msgs_per_s=round((decoder.msgs - logged_msgs) / (now - logged_at), 1),
                    lines=decoder.lines, msgs=decoder.msgs, bad_checksum=decoder.bad_checksum,
                    bad_lines=decoder.bad_lines, foreign_datagrams=decoder.foreign,
                    targets=len(decoder.states),
                )  # fmt: skip
                logged_at, logged_msgs = now, decoder.msgs


class AisNmeaAdapter(ReceiverAdapter):
    kind = "ais_nmea"
    decoder = AisDecoder


class SbsAdapter(ReceiverAdapter):
    kind = "adsb_sbs"
    decoder = SbsDecoder


RECEIVERS: dict[str, type[ReceiverAdapter]] = {a.kind: a for a in (AisNmeaAdapter, SbsAdapter)}
