# T-202: Simulator adapter for dev/test

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | S (≤ 0.5 day) |
| Status | done (audit PASS) |
| Depends on | [T-201](T-201-worker-adapter-framework.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Move the client-side simulation into a worker adapter that can generate up to 2k tracks.

## Context
- `App.tsx:320-380` simulation tick
- `INITIAL_FLEET` waypoints
- `vtc_domain.spatial` (move along bearing, bearing)
- FR-10

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- **Must do first (from T-201 audit):** give the worker its own minimal env in compose (DATABASE_URL, REDIS_URL, egress/internal allowlists, HTTPS_PROXY, CA_BUNDLE, APP_PROFILE; SECRETS_KEY only when T-205 needs it) instead of `*app-env`; set `stop_grace_period: 15s`
- `simulator` adapter: seed fleet or N synthetic tracks, tick rate
- Enabled only when `FEATURE_SIMULATOR=true`

**Out**
- Removing the client simulation (T-306)

## Acceptance criteria
- [x] Same movement as today for the seed fleet (fixture check)
- [x] Sustains 2k tracks at 1 Hz with headroom

## Tests
- Unit test of tick math; perf smoke

## Notes
- Audit PASS (no High/Medium). Worker env is now a minimal `&worker-env` anchor (merged into `&app-env`); no session/OIDC/ArcGIS secrets or SECRETS_KEY in the worker; `stop_grace_period: 15s`.
- Simulator: `seed` mode is a line-for-line port of the web `advanceTracks` (parity within 1e-6 over 3,000 ticks); `synthetic` up to 2,000 tracks; 1 emit per tick; absolute monotonic deadlines, late ticks skipped. 2,000 tracks ≈ 5–18 ms CPU per tick.
- Registered only when `FEATURE_SIMULATOR=true`; worker settings refuse it where the profile disallows it. Dev seed adds a **disabled** `Simulator (seed fleet)` source. `/api/v1/feeds/demo-ais` stays until T-306.

## Open audit findings (Low, not fixed)
- TrackQueue caps batches, not tracks (a 2,000-track batch ≈ 2.7 MB) → cap total tracks or lower `worker_queue_batches` (**do in T-206**).
- Seed source `domain` is `vessel` though the fleet includes helicopters (UI label only; fusion uses each track's domain).
- Worker `APP_PROFILE` defaults to development when unset (same as the API); enterprise stack is protected by preflight + DEPLOY_STACK.
- Settings error label falls back to `APP_PROFILE` for whole-model errors.
- No cap on simulator sources per worker (admin-only, dev/test only).
- No per-tick log; batches visible only as the `consumed` count in the 30 s `reconciled` log.
