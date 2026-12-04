# T-204: Own receiver adapters (AIS NMEA, ADS-B SBS)

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E2 Enterprise integrations |
| Size | L (≤ 2 days) |
| Status | todo |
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
- [ ] Recorded sample streams decode to expected tracks (golden tests)
- [ ] Survives receiver disconnect/reconnect

## Tests
- Golden-file unit tests; integration with a local TCP replay server
