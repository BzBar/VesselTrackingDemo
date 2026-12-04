# T-102: Database schema and Alembic migrations

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | L (≤ 2 days) |
| Status | done (audit PASS) |
| Depends on | [T-101](T-101-fastapi-skeleton.md) |
| Blocks | [T-103](T-103-local-auth.md), [T-201](T-201-worker-adapter-framework.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Create the persistent model from SPEC §6.1 (no position history).

## Context
- SPEC §6.1 Data Schema
- `vtc_domain` models
- Seed `thailandFleetSeed.ts`

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- SQLAlchemy 2 async models + GeoAlchemy2; Alembic migrations
- Tables: users, roles, user_roles, audit_log, assets (with `last_*` snapshot), data_sources, geofences, alerts, gis_layers, gis_features (GIST), basemaps, bookmarks, facilities
- Indexes and constraints; alerts retention job (1 year)
- Dev seed command from the fleet seed (facilities, geofences, bookmarks, a dev OSM basemap)

**Out**
- Business logic
- Any position history table

## Acceptance criteria
- [x] `make db-migrate` on an empty DB succeeds and is idempotent; downgrade works
- [x] Seed runs on a fresh DB

## Tests
- testcontainers PostGIS: migrate up/down, insert, bbox query

## Open audit findings (Low, not fixed per one-fix-round rule)
- Migrations run on every fastapi start without a lock → second replica crash-loops on duplicate DDL; add `pg_advisory_xact_lock` in `migrate()`.
- Migrations and app share one superuser role → T-105: separate `MIGRATION_DATABASE_URL` (owner) and restricted runtime role (otherwise the app can drop the audit trigger).
- `make db-downgrade` (default `-1` = base on 0001) drops all tables incl. `audit_log` with no production guard.
- No tests for `ck_geofences_geom_matches_radius` and the one-default-basemap partial unique index.
- Never edit a released migration in place again (0001 was edited before release only).

## Policy questions for the user (before T-105)
- Open/acknowledged alerts are kept forever; only resolved alerts older than 1 year are purged.
- Append-only `audit_log` stores emails/IPs that cannot be erased (PDPA erasure requests).
