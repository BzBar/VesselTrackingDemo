# T-403: Alert notifications

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E2 Enterprise integrations |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-208](T-208-geofence-worker.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Notify people outside the console about critical alerts.

## Context
- FR-5, SPEC §9.3 Q6 (channels)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Notifier in the worker consuming `alerts.new`; channel plug-ins: SMTP email (tested against Mailpit in development), Microsoft Teams (Workflows webhook), LINE Messaging API
- Routing by severity/geofence, quiet hours, rate limits
- Secrets encrypted server-side; delivery log

**Out**
- SMS

## Acceptance criteria
- [ ] Critical alert delivered within 30 s
- [ ] Retries with backoff; failures visible

## Tests
- Integration with mocked channels
