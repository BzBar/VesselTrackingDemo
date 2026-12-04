# fixtures

Shared JSON test vectors (distance, bearing, point-in-polygon, area, coord format,
geofence scenarios) read by both pytest and Vitest so the Python and TypeScript
formulas cannot drift apart. See SPEC §7. Regenerate with `make fixtures`
(`scripts/gen-fixtures.ts`; `weather.json` is frozen legacy `/api/weather/*` output for canned upstream bodies, its generator ran the retired legacy server); `normalizers.json` is hand-written from `legacy/server.ts` `/api/feeds/test`.
