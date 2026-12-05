# T-204: Own receiver adapters (AIS NMEA, ADS-B SBS)

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E2 Enterprise integrations |
| Size | L (≤ 2 days) |
| Status | done |
| Depends on | [T-201](T-201-worker-adapter-framework.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Ingest from in-house AIS and ADS-B receivers on the internal network.

## Context
- SPEC §9.3 Q2 (formats/hosts to confirm)
- Glossary: NMEA `!AIVDM`, SBS port 30003

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `ais_nmea` adapter: TCP client / UDP listener, multi-part assembly, checksum, decode with pyais (types 1/2/3/5/18/19/24)
- `adsb_sbs` adapter: SBS-1 BaseStation CSV over TCP, merge MSG types per ICAO24
- Hosts must be in `INTERNAL_ALLOWLIST`; reconnect with backoff; message-rate metric

**Out**
- Beast binary format (follow-up if needed)

## Acceptance criteria
- [x] Recorded sample streams decode to expected tracks (golden tests)
- [x] Survives receiver disconnect/reconnect

## Tests
- Golden-file unit tests; integration with a local TCP replay server

## Open audit findings (Low, not fixed)
- SBS track/speed not range-checked (`heading_deg=-999`, negative speed pass; `float()` accepts `"1_0"`, `"1e3"`) → require `0 <= track < 360`, `speed >= 0`.
- UDP trusts only the sender IP (spoofable on the LAN); socket binds 0.0.0.0 → optional bind address or a `shortcut:` note. No compose UDP port mapping yet.
- If `_flush` raises, the flusher task dies silently while reading continues → `asyncio.wait(..., FIRST_EXCEPTION)` or a done-callback log.
- `limit=READ_CHUNK` on the stream reader is unused (reads use `read()`, not `readline`) → delete.
- A receiver disconnect shows only as stale `last_ok_at`, not `last_error` (reconnect is internal).
- AIS ship type/dimensions dropped: `NormalizedTrack` has no fields for them (domain + fusion change). Tag-block lines and non-`AI` talkers (`!BSVDM`) count as bad lines.
