# SPEC — Vessel & Helicopter Tracking Console (Enterprise Edition)

> เวอร์ชันเอกสาร: 1.1 · วันที่: 2026-12-04 · ผู้เขียน: Technical Lead
> สถานะ: Draft for review (decisions confirmed) · Tickets: [`docs/tickets/`](docs/tickets/README.md)

---

## 1. Executive Summary

**ระบบนี้คืออะไร:** Console สำหรับติดตามเรือ (AIS) และเฮลิคอปเตอร์ (ADS-B) ในอ่าวไทยและน่านน้ำไทย สำหรับงาน offshore logistics มีความสามารถหลัก 4 ด้าน คือ แผนที่ real-time, geofence และ spatial alerts, ข้อมูลสภาพอากาศทางทะเล (ลม คลื่น เรดาร์) และการนำเข้า GIS layers (Shapefile, ArcGIS)

**สถานะปัจจุบัน:** เป็น prototype ที่สร้างด้วย Google AI Studio (~8.7k LOC) ซึ่ง UX และ domain logic ทำไว้ค่อนข้างดี แต่**ยังไม่พร้อมสำหรับ production** ด้วยเหตุผลดังนี้
- ข้อมูลตำแหน่งทั้งหมดเป็นการจำลอง (simulation) ฝั่ง browser
- ไม่มี database ทุกอย่างหายไปเมื่อ refresh
- geofence ประมวลผลใน browser ของผู้ใช้แต่ละคน จึงไม่ใช่แหล่งความจริงเดียวของระบบ (not authoritative)
- authentication เป็น passcode ร่วมเพียงตัวเดียว และไม่มี user, RBAC หรือ audit
- ไม่มี tests, CI, container และ git

**เป้าหมาย Enterprise:** เป็นระบบที่ deploy แบบ **on-premise** บน **internal domain** ซึ่งเข้าถึงได้เฉพาะผ่าน **VPN จาก laptop ของ MD (managed device)** ส่วนตัว server ออก internet ได้ผ่าน egress allowlist ระบบรับตำแหน่งจริงจาก **commercial AIS/ADS-B feeds**, **receiver ของตัวเอง** และ **free APIs** (เปิดดูเป็นครั้งคราว) ใช้ **Local accounts + RBAC** ในช่วงพัฒนา และ **Azure AD (Entra ID)** เป็นเป้าหมายสุดท้าย รองรับ **< 2k tracks** และ **ผู้ใช้พร้อมกัน ≤ 100 คน** เก็บเฉพาะ**ตำแหน่งล่าสุด** (replay เป็นอีกแอปแยกต่างหาก) พร้อม audit trail

**การตัดสินใจหลัก (ยืนยันแล้ว):**

| ด้าน | การตัดสินใจ |
|---|---|
| Repo | Greenfield polyglot monorepo ที่ reuse UI และ pure logic เดิม |
| Backend | **Python**: FastAPI (API + WebSocket) + asyncio worker (ingest, fusion, geofence, notifier) |
| Frontend | React 19 + Vite + Tailwind + **Leaflet** (คงไว้), Zustand + TanStack Query, typed client ที่ generate จาก OpenAPI |
| Logic split | geofence engine อยู่ใน Python เท่านั้น; เครื่องมือวัดระยะ/พื้นที่/แปลงพิกัดคงไว้ใน browser (TS) และทดสอบสูตรที่ซ้ำกันด้วย shared fixtures |
| Data | PostgreSQL 16 + PostGIS (config, users, audit, alerts) + Redis 7 (latest positions, trail สั้น, sessions, pub/sub) โดย**ไม่เก็บ history** |
| Basemap | Production: **ArcGIS MapServer ภายในองค์กร** · Dev: OSM/CARTO |
| Auth | Local (argon2id) + RBAC ผ่าน `AuthProvider` abstraction → OIDC Entra ID |
| Network | Inbound: internal domain + VPN เท่านั้น · Outbound: egress allowlist |
| Deploy | Docker Compose on-prem |
| Team | 1 dev + AI agents → ทำทีละ ticket ตาม critical path |
| Environments | **code ชุดเดียว + profiles** (`development` / `enterprise_test` / `production`) โดยทำ **Core track ให้เสร็จก่อนด้วย open source/free data** แล้วจึงเสียบ enterprise adapters (§5.10) |

---

## 2. Current State Analysis

### 2.1 Technology Stack

| Layer | Technology | Version | หมายเหตุ |
|---|---|---|---|
| UI framework | React | 19 | SPA เดียว ไม่มี router |
| Build | Vite | 8 | ใช้เป็น middleware ใน Express ตอน dev |
| Styling | Tailwind CSS | 4 | dark/light theme |
| Map | Leaflet | 1.9 | DOM markers + canvas สำหรับ wind particles |
| GIS parsing | shpjs | 6 | อ่าน Shapefile (.zip) ฝั่ง client |
| Animation / icons | motion, lucide-react | 12 / 0.546 | |
| Backend | Express | 4 | ไฟล์เดียว `server.ts` (1,140 บรรทัด) |
| Language | TypeScript | 7 | `tsc --noEmit` เป็น lint ตัวเดียวที่มี |
| Runtime | Node.js (tsx) | 22 types | มีทั้ง `bun.lock` และ npm scripts |
| ไม่ได้ใช้งาน | `@google/genai`, `dotenv` (เฉพาะ env) | | เหลือมาจาก template ของ AI Studio |

### 2.2 Architecture ปัจจุบัน

```text
┌──────────────────────────── Browser (single user) ─────────────────────────────┐
│  App.tsx  (god component — ถือ state ทั้งหมด ~40 useState)                      │
│   ├─ Simulation tick (setInterval)  → move assets along waypoints             │
│   ├─ evaluateGeofences()            → alerts (in-memory)                       │
│   ├─ polling: wind 10m / marine+radar 5m                                       │
│   ├─ localStorage: extent bookmarks                                            │
│   ├─ ThailandMapViewport (Leaflet, 1.9k LOC)                                   │
│   ├─ OperationsDrawer (tabs: operations/geofences/gis/adapters, 1.5k LOC)      │
│   └─ AssetInspectorPanel · GeofenceRuleModal · WindParticleCanvas · AdminGate  │
└───────────────────────────────┬────────────────────────────────────────────────┘
                                │ fetch (JSON, Bearer admin token)
┌───────────────────────────────▼────────────────────────────────────────────────┐
│  server.ts (Express 4, :3000)                                                  │
│   ├─ Admin passcode / HMAC token (in-memory state)                              │
│   ├─ Weather proxies + in-memory cache + synthetic fallback                     │
│   ├─ Feed test / normalizer (OpenSky, ADS-B v2, generic JSON) · demo AIS        │
│   ├─ ArcGIS probe / feature query proxy                                         │
│   └─ Vite middleware (dev) | static dist (prod)                                  │
└───────────────────────────────┬────────────────────────────────────────────────┘
                                ▼
   Open-Meteo · RainViewer · OpenSky · adsb.lol · ArcGIS · OSM/Carto/Esri/OpenSeaMap tiles · Google Fonts
```

### 2.3 Module Map

| ไฟล์ | LOC | หน้าที่ | Reuse ในระบบใหม่ |
|---|---|---|---|
| `server.ts` | 1,140 | auth, weather proxy, feed normalizer, ArcGIS proxy, static serve | port logic ไปเป็น FastAPI routers และ Python (normalizers, fallback generators) |
| `src/App.tsx` | 1,121 | state ทั้งหมด, simulation, polling, handlers | แตกเป็น stores + features |
| `src/components/ThailandMapViewport.tsx` | 1,930 | basemaps, markers, trails, geofence draw, measure, bookmarks, overlays | แตกเป็น layer modules |
| `src/components/OperationsDrawer.tsx` | 1,505 | 4 workspace tabs | แตกเป็น feature tabs |
| `src/components/AssetInspectorPanel.tsx` | 244 | รายละเอียด asset | ✅ reuse |
| `src/components/GeofenceRuleModal.tsx` | 364 | สร้าง/แก้ rule | ✅ reuse (ต่อ API) |
| `src/components/WindParticleCanvas.tsx` | 210 | wind particle animation | ✅ reuse / port เป็น layer |
| `src/components/AdminGatePanel.tsx` | 143 | passcode gate | ❌ แทนด้วย login + RBAC |
| `src/utils/spatialMath.ts` | 250 | haversine, bearing, point-in-geometry, area, coord format, wind sampling | ✅ คงใน web เฉพาะที่ UI ใช้ (measure, coord format, wind) + port ส่วนที่ server ใช้ไป `vtc_domain` (Python) |
| `src/utils/geofenceEngine.ts` | 220 | rule matching + evaluation (4 rule types) | ➡️ port ไป `vtc_domain` (Python) แล้วลบออกจาก web |
| `src/utils/shapefileParser.ts` | 313 | Shapefile → geofences / GeoJSON | ➡️ แทนด้วย import ฝั่ง server (pyshp) / คง preview ฝั่ง web ได้ |
| `src/types/tracking.ts` | 280 | domain types ทั้งหมด | ➡️ Pydantic models (Python) + TS types ที่ generate จาก OpenAPI |
| `src/data/thailandFleetSeed.ts` | 900 | 12 vessels, 10 helicopters, 10 facilities, 4 geofences, sector presets, API presets | ใช้เป็น seed สำหรับ dev/test |

### 2.4 Core Functionalities

1. **Live tracking (simulated):** assets เคลื่อนที่ตาม waypoints ทุก tick (`App.tsx:320`) ขนาด step = `baseSpeedKts × 12s × simSpeed` เก็บ trail 26 จุดล่าสุด มี play/pause และปรับความเร็วได้
2. **Geofence & alerts:** มี rule 4 แบบ ได้แก่ `exclusion_breach`, `entry_exit`, `speed_limit`, `loiter_limit` เลือก target ได้แบบ all / by_type / by_group / by_asset_list มี severity 3 ระดับ geometry เป็น polygon หรือ circle (หน่วย NM) และมีที่มา 3 แบบ คือ preset, วาดเอง หรือนำเข้าจาก Shapefile
3. **Weather & metocean:** wind grid 7×7 (10m/80m) จาก Open-Meteo แสดงเป็น particle animation, marine wave/swell ตามสถานี และ radar tiles จาก RainViewer ทุกตัวมี cache 10 นาที และ synthetic fallback
4. **GIS:** basemap 5 แบบ (auto/dark/voyager/OSM/Esri Ocean), OpenSeaMap seamarks, นำเข้า Shapefile (WGS84), ArcGIS MapServer (tiles) และ FeatureServer (query → GeoJSON), ปรับ opacity/สีได้
5. **External feeds:** ทดสอบ endpoint และ normalize schema ของ OpenSky / ADS-B v2 / generic JSON (สูงสุด 40 tracks) มี demo AIS feed และ free API presets 6 ตัว
6. **Map tools:** วัดระยะ/พื้นที่/ตำแหน่ง (DD/DM/DMS; nm/km/m), วาด polygon/circle, extent bookmarks (CRUD ใน localStorage), follow asset, lock ขอบเขตไว้ที่ประเทศไทย
7. **Admin gate:** passcode เดียว (จาก env หรือ claim ครั้งแรก) ใช้ปลดล็อก tabs Geofences / GIS / Adapters

### 2.5 Domain Model (ปัจจุบัน)

```text
TrackAsset ──(fleetGroup, assetType)──► GeofenceZone.targetValues
   │ id, domain(vessel|helicopter), identifier(MMSI|ICAO24), callsign, lat/lon,
   │ speedKts, headingDeg, altitudeFt, navStatus, trail[], waypoints[]
   ▼
SpatialAlertEvent { ruleId, assetId, severity, reason, timestamp, acknowledged }
GeofenceZone { geometry(polygon|circle), ruleType, targetMode, severity, enabled }
GisOverlayLayer { kind(shapefile|arcgis_*), geojson?, serviceUrl? }
ManagedApiSource { adapterKind, endpointUrl, tracks[], metoceanStations? }
MetOceanStation · WindGridPayload · ExtentBookmark · OffshoreFacility
```

### 2.6 API Endpoints (ปัจจุบัน)

| Method | Path | Auth | หน้าที่ |
|---|---|---|---|
| GET | `/api/health` | – | health check |
| GET | `/api/admin/status` | – | สถานะ passcode และ token |
| POST | `/api/admin/claim` | – | ตั้ง passcode ครั้งแรก ⚠️ |
| POST | `/api/admin/login` | – | แลก passcode เป็น token |
| POST | `/api/admin/logout` | Bearer | revoke jti |
| GET | `/api/weather/thailand-wind` | – | wind grid |
| GET | `/api/weather/thailand-marine` | – | marine stations |
| GET | `/api/weather/thailand-radar` | – | radar tile URL |
| GET | `/api/feeds/demo-ais` | Admin | demo AIS tracks |
| POST | `/api/feeds/test` | Admin | proxy ไปยัง URL ใดก็ได้ + normalize ⚠️ |
| GET | `/api/arcgis/probe` | Admin | metadata ของ ArcGIS service |
| GET | `/api/arcgis/feature` | Admin | query FeatureServer → GeoJSON |
| GET | `*` | – | SPA fallback (prod) |

### 2.7 External Dependencies (runtime)

Open-Meteo (forecast + marine), RainViewer, OpenSky Network, adsb.lol, ArcGIS (ผู้ใช้ระบุ URL เอง), tile servers (OSM, CARTO, Esri, OpenSeaMap), Google Fonts ทุกตัวต้องใช้ internet สาธารณะ ซึ่งเป็นปัญหาสำหรับการ deploy แบบ on-prem

---

## 3. Gap Analysis

| # | หมวด | ปัญหา | หลักฐาน | Severity |
|---|---|---|---|---|
| G1 | Security | ผู้เรียกคนแรกตั้ง admin passcode เองได้ (`/api/admin/claim`) | `server.ts:507` | 🔴 High |
| G2 | Security | `SESSION_SECRET` สุ่มใหม่ทุกครั้งที่ restart ถ้าไม่ได้ตั้งค่า ทำให้ token ทั้งหมดใช้ไม่ได้ และทำ multi-instance ไม่ได้ | `server.ts:15` | 🟠 Med |
| G3 | Security | SSRF guard ตรวจแค่ string ไม่ resolve DNS, ไม่กัน IPv6 ULA/link-local, decimal/octal IP, DNS rebinding หรือ redirect | `server.ts:202` | 🔴 High |
| G4 | Security | ไม่มี user, RBAC หรือ audit log ทุกคนใช้ passcode เดียวกัน | `server.ts:40` | 🔴 High |
| G5 | Security | token ของ upstream ส่งมาจาก browser ใน body และ admin token เก็บใน JS memory | `server.ts:639` | 🟠 Med |
| G6 | Security | ไม่มี helmet/CSP/CORS policy และไม่มี input validation schema | `server.ts:488` | 🟠 Med |
| G7 | Security | rate-limit map และ `revokedJtis` โตได้ไม่จำกัด (memory DoS) | `server.ts:19-31` | 🟡 Low |
| G8 | Data | ไม่มี persistence: geofences, alerts, GIS layers และ API sources หายเมื่อ refresh | `App.tsx:116-121` | 🔴 High |
| G9 | Architecture | simulation และ geofence ทำฝั่ง client แต่ละ browser จึงได้ผลต่างกัน และ alert ไม่ใช่ source of truth | `App.tsx:320` | 🔴 High |
| G10 | Architecture | มี god components 3 ตัว รวมกว่า 4.5k LOC ทำให้แก้ไขยากและ re-render ทั้งแอปทุก tick | `App.tsx`, `ThailandMapViewport.tsx`, `OperationsDrawer.tsx` | 🟠 Med |
| G11 | Architecture | `server.ts` เป็นไฟล์เดียว in-memory cache ใช้ร่วมกันข้าม instance ไม่ได้ และใช้ polling แทน push | `server.ts:151,335` | 🟠 Med |
| G12 | Performance | Leaflet ใช้ DOM marker ต่อ asset ซึ่งจะเริ่มช้าเมื่อเข้าใกล้ 2k tracks (แก้ได้ด้วย canvas renderer) | `ThailandMapViewport.tsx` | 🟡 Low |
| G13 | Ops | script `start` รัน `node server.ts` (ไฟล์ TS) ทำให้ build ฝั่ง prod เสีย และ port 3000 ถูก hard-code | `package.json`, `server.ts:123` | 🟠 Med |
| G14 | Ops | ไม่มี git, CI, Docker, logging และ metrics | – | 🟠 Med |
| G15 | Ops | basemap hard-code เป็น tile server สาธารณะ ใช้ basemap ภายในองค์กรไม่ได้ และโหลด fonts จาก Google | `index.html`, `ThailandMapViewport.tsx:103-119` | 🟠 Med |
| G16 | Quality | ไม่มี tests เลย และ lint มีแค่ `tsc` | `package.json` | 🟠 Med |
| G17 | Hygiene | dependency ที่ไม่ได้ใช้ (`@google/genai`), ชื่อ package "react-example", artifact ของ AI Studio (`.aistudio/`, `DISABLE_HMR`) | `package.json`, `vite.config.ts` | 🟡 Low |

---

## 4. Enterprise Requirements

### 4.1 Functional (FR)

| ID | Requirement |
|---|---|
| FR-1 | รับตำแหน่งจริงจากหลายแหล่ง: commercial AIS/ADS-B, receiver ของตัวเอง (AIS NMEA, ADS-B SBS) และ free APIs (เปิด/ปิดได้) |
| FR-2 | รวมข้อมูลจากหลายแหล่ง (fusion/dedupe) ตาม MMSI/ICAO24 และระบุแหล่งที่มาของแต่ละ track |
| FR-3 | แผนที่ real-time ที่อัปเดตแบบ push (ไม่ใช่ polling) พร้อม trail สั้นๆ |
| FR-4 | Geofence engine ฝั่ง server ที่ทำงานตลอด 24/7 แม้ไม่มีใครเปิดหน้าจอ |
| FR-5 | Alert lifecycle: new → acknowledged → resolved โดยบันทึกว่าใครทำเมื่อไร และแจ้งเตือนผ่าน email/Teams/LINE |
| FR-6 | Persist ทุก configuration (geofences, GIS layers, bookmarks, API sources, basemaps) ใช้ร่วมกันทั้งองค์กร |
| FR-7 | User management, RBAC และ audit log |
| FR-8 | Weather/metocean layers (คงความสามารถเดิม) |
| FR-9 | GIS import (Shapefile, ArcGIS) เก็บลง PostGIS และใช้ ArcGIS MapServer ภายในเป็น basemap |
| FR-10 | Simulator สำหรับ dev/test เท่านั้น (ปิดใน production) |
| FR-11 | UI สองภาษา TH/EN |
| — | **ไม่อยู่ใน scope:** track history และ replay (เป็นอีกแอปแยก ระบบนี้ไม่ต้องส่งข้อมูลให้) |

### 4.2 Non-Functional (NFR)

| ID | Requirement | Target |
|---|---|---|
| NFR-1 | Concurrent tracks | ≥ 2,000 |
| NFR-2 | Concurrent users | ≥ 100 |
| NFR-3 | Latency จากตำแหน่งเข้าระบบถึงแสดงบนจอ | p95 < 2 s |
| NFR-4 | Geofence evaluation latency | p95 < 5 s |
| NFR-5 | Availability | 99.5% ในเวลาทำการ (single node + backup; HA เป็น optional) |
| NFR-6 | Retention | ตำแหน่ง: เก็บแค่ล่าสุดและ trail ≤ 30 นาที · alerts 1 ปี · audit ≥ 1 ปี |
| NFR-7 | Security | OWASP ASVS L2, TLS ทุกจุด (internal CA), secrets ไม่อยู่ใน repo |
| NFR-8 | Network access | แอปเข้าถึงได้เฉพาะ internal domain จาก VPN subnet (MD laptops) และ server ออก internet ได้เฉพาะ host ใน allowlist |
| NFR-9 | Compliance | PDPA (ข้อมูลผู้ใช้, audit) |
| NFR-10 | Resilience | basemap ภายในและ fonts self-hosted ส่วน weather/free API ลดระดับการทำงาน (graceful degrade) เมื่อ upstream ล่ม |
| NFR-11 | Observability | metrics, logs และ traces รวมศูนย์ มี health/readiness probes |
| NFR-12 | Test coverage | `vtc_domain` ≥ 90%, api ≥ 70% |
| NFR-13 | Browser | Chrome/Edge 2 เวอร์ชันล่าสุด หน้าจอ ≥ 1366px |

---

## 5. Target Architecture

### 5.1 ภาพรวม

```text
 MD laptop ──VPN──► internal DNS: vtc.<corp>.internal
                         ┌──────────────── On-prem host (Docker Compose) ────────────────┐
 Browser (React SPA) ◄──►│ Reverse proxy (Nginx/Caddy, TLS from internal CA,            │
   WS + REST            │                allow VPN subnet only)                          │
                         │   ├─ web     : static SPA + self-hosted fonts                  │
                         │   ├─ api     : FastAPI  REST /api/v1 + WebSocket /ws           │
                         │   │            auth · rbac · audit · geofences · gis ·         │
                         │   │            bookmarks · sources · basemaps · weather proxy │
                         │   ├─ worker  : asyncio  ingest adapters → fusion →            │
                         │   │            geofence evaluator → notifier                   │
                         │   ├─ postgres: PostgreSQL 16 + PostGIS                        │
                         │   ├─ redis   : latest state · trail · pub/sub · sessions      │
                         │   └─ (opt) observability: OTel collector · Prometheus · Grafana · Loki│
                         └───────┬─────────────────────────────┬───────────────────────────┘
                                 │ egress allowlist            │ internal network
     Commercial AIS/ADS-B · Open-Meteo · RainViewer ·     Internal ArcGIS MapServer (basemap/layers)
     OpenSky · adsb.lol · Entra ID                        Own receivers (AIS NMEA TCP/UDP, ADS-B SBS)
```

**Data flow:** adapter (worker) → `NormalizedTrack` → fusion (dedupe ตาม `domain:identifier`, เลือก source ตาม priority/ความสด) → (1) `HSET track:{id}` + `GEOADD tracks:geo` ใน Redis, (2) `LPUSH`/`LTRIM` trail สั้นๆ, (3) publish `tracks.delta` → api WebSocket ส่งให้ client ที่ subscribe bbox นั้นอยู่ → geofence evaluator (process เดียวกัน) ประเมิน rule ต่อ delta แล้วเขียน `alerts` ลง PostgreSQL จากนั้น publish `alerts.new` → notifier

### 5.2 Monorepo Layout

```text
apps/
  web/            React 19 + Vite + Tailwind + Leaflet (ย้ายจาก src/)   — pnpm
  api/            FastAPI: auth, users, rbac, audit, geofences, gis, bookmarks,
                  sources, basemaps, weather, alerts, ws                — uv
  worker/         asyncio: adapters/*, fusion, geofence, notifier       — uv
packages/
  vtc_domain/     Python: models, spatial math, geofence engine, feed normalizers (pure, tested)
  fixtures/       shared JSON test vectors (ใช้ทั้ง pytest และ Vitest)
infra/
  compose/        docker-compose.yml, nginx/caddy config, .env.example
docs/
  adr/  tickets/  runbooks/
Makefile / justfile  — คำสั่งรวม: setup, lint, typecheck, test, gen-client, up
```

### 5.3 Backend (Python)

| ส่วน | เลือกใช้ | เหตุผล |
|---|---|---|
| Web framework | **FastAPI** + Uvicorn (uvloop, httptools) | async เร็ว, OpenAPI อัตโนมัติ, WebSocket ในตัว, ecosystem ใหญ่ |
| Validation/config | Pydantic v2 + pydantic-settings | core เป็น Rust (เร็ว), validate env ตอน start |
| DB | SQLAlchemy 2 (async) + asyncpg + GeoAlchemy2 | type-safe, รองรับ PostGIS ได้ดี |
| Migrations | Alembic | มาตรฐานของ SQLAlchemy |
| Geometry | Shapely 2 + pyproj | point-in-polygon, buffer, area แบบ geodesic |
| Shapefile import | pyshp (+ pyproj สำหรับ reprojection) | เบา ไม่ต้องใช้ GDAL |
| AIS decode | pyais | รองรับ NMEA หลาย message types |
| HTTP client | httpx (custom transport ใน `safe_fetch`) | async, timeouts, กำหนด proxy ได้ |
| Redis | redis-py (asyncio) | |
| Password | argon2-cffi (argon2id) | |
| OIDC (Phase 4) | Authlib | |
| Logging/tracing | structlog (JSON) + OpenTelemetry | |
| Tooling | uv (workspace), ruff (lint+format), mypy --strict, pytest + pytest-asyncio + testcontainers | เร็วและเข้มงวด |

**HTTP hardening:** security headers middleware (CSP, HSTS, X-Content-Type-Options, frame-ancestors), CORS allowlist (internal origin เท่านั้น), จำกัดขนาด request, Pydantic validation, exception handler ที่ไม่ส่ง stack trace ออกไป, `TrustedHostMiddleware`

**`safe_fetch`:** resolve DNS แล้วตรวจทุก IP (IPv4/IPv6 private, loopback, link-local, ULA, CGNAT, metadata, IPv4-mapped IPv6) ด้วย `ipaddress`, เชื่อมต่อไปยัง IP ที่ตรวจแล้ว (กัน DNS rebinding), จำกัด redirect ≤ 3 ครั้งและตรวจซ้ำทุก hop, timeout, จำกัดขนาด response, ใช้ `EGRESS_ALLOWLIST` จาก config
- **ข้อยกเว้น:** ArcGIS ภายในและ receivers อยู่ใน internal network จึงต้องประกาศใน `INTERNAL_ALLOWLIST` อย่างชัดเจน (host:port) ไม่ใช่ปลดล็อก private ranges ทั้งหมด

### 5.4 Data Layer
- **PostgreSQL 16 + PostGIS 3:** users, roles, audit, assets registry (พร้อม snapshot ตำแหน่งล่าสุดไว้ใช้ตอน restart), geofences, alerts, GIS layers/features, bookmarks, basemaps, data sources
- **Redis 7 (AOF on):** `track:{id}` (latest), `tracks:geo` (GEO index สำหรับ bbox), `trail:{id}` (list ≤ 30 นาที), pub/sub channels `tracks.delta` / `alerts.new` / `alerts.updated` (ack/resolve, from the API) / `source.status`, sessions, rate limits, weather cache, geofence presence state
- **ไม่มี** track history (ไม่ใช้ TimescaleDB)

### 5.5 Real-time
- FastAPI WebSocket `/ws` ตรวจ session cookie และ origin ตอน handshake
- Client ส่ง `subscribe {bbox, filters}` server ส่ง snapshot จาก `GEOSEARCH` ตามด้วย `delta` ทุก 1 s
- รันหลาย uvicorn workers ได้เพราะ fan-out ผ่าน Redis pub/sub
- ที่ < 2k tracks ไม่จำเป็นต้องทำ clustering ฝั่ง server

### 5.6 Frontend
- **คง Leaflet:** ใช้ `L.canvas()` renderer / circleMarker + rotated icons บน canvas สำหรับ tracks เพื่อให้ได้ ≥ 30 fps ที่ 2k tracks
- **Basemap:** ตั้งค่าผ่าน API (`/basemaps`) ใน production ใช้ ArcGIS MapServer ภายใน (`/tile/{z}/{y}/{x}` หรือ export) ส่วน dev ใช้ OSM/CARTO; ArcGIS layer เดิมใน `ThailandMapViewport.tsx` ใช้ต่อได้
- **State:** Zustand (UI/map) + TanStack Query (server state) + live track store แยกจาก React render
- **Client:** `openapi-typescript` + `openapi-fetch` generate จาก FastAPI OpenAPI ทำให้ type ตรงกันทั้งสองฝั่ง
- **Logic ใน browser:** `spatialMath.ts` เฉพาะที่ UI ใช้ (measure distance/area/position, coord format, wind sampling) ส่วน `geofenceEngine.ts` ลบออกจาก web เมื่อ server พร้อม
- **โครงสร้าง:** `features/{tracking,geofences,gis,weather,sources,alerts,admin}` + `map/layers/*` + `map/tools/*`
- **i18n:** TH/EN (i18next) พร้อม a11y; self-host fonts

### 5.7 Auth & RBAC
- **Phase 1:** Local accounts ใช้ argon2id, session ใน Redis ส่งผ่าน cookie `HttpOnly; Secure; SameSite=Lax`, มี CSRF token (double-submit) สำหรับ mutation, lockout/rate limit, password policy และ bootstrap admin ด้วย CLI (ไม่มี claim ผ่าน HTTP)
- **Phase 4:** `OidcAuthProvider` (Authlib) สำหรับ Azure AD (Entra ID) ใช้ Authorization Code + PKCE map App Roles/Groups → roles ภายใน และยังเก็บ local break-glass admin ไว้

**Roles และสิทธิ์ (permission matrix):**

| Permission | Viewer | Dispatcher | GIS Admin | System Admin |
|---|:-:|:-:|:-:|:-:|
| ดูแผนที่ / tracks / weather | ✅ | ✅ | ✅ | ✅ |
| ดู alerts | ✅ | ✅ | ✅ | ✅ |
| acknowledge/resolve alerts | | ✅ | ✅ | ✅ |
| ส่วนตัว: bookmarks | ✅ | ✅ | ✅ | ✅ |
| bookmarks ร่วมทั้งองค์กร | | | ✅ | ✅ |
| CRUD geofences | | | ✅ | ✅ |
| CRUD GIS layers / basemaps / ArcGIS | | | ✅ | ✅ |
| จัดการ data sources / adapters | | | | ✅ |
| จัดการ users / roles | | | | ✅ |
| ดู audit log | | | | ✅ |

### 5.8 Deployment & Network (On-prem)
- **Docker Compose:** services `proxy`, `web`, `api`, `worker`, `postgres`, `redis` (+ `observability` profile) ใช้ image แบบ multi-stage, non-root, read-only rootfs ถ้าทำได้, healthchecks, named volumes
- **Inbound:** DNS ภายใน (`vtc.<corp>.internal`), TLS จาก internal CA, firewall/proxy อนุญาตเฉพาะ VPN subnet, ไม่มี public IP
- **Outbound:** ผ่าน egress allowlist (`EGRESS_ALLOWLIST`, `HTTPS_PROXY` ขององค์กรถ้ามี) และใช้ internal allowlist สำหรับ ArcGIS/receivers
- **Backup:** `pg_dump`/pgBackRest ตามรอบ + Redis AOF; HA เป็น optional
- **Cloud:** ไม่อยู่ใน scope ตอนนี้ แต่ใช้ container และ config ผ่าน env ทำให้ย้ายได้ภายหลัง

### 5.9 Observability
structlog (JSON + request id) → Loki; OpenTelemetry (FastAPI, httpx, SQLAlchemy, redis instrumentation) → Prometheus/Tempo; Grafana dashboards (ingest rate ต่อ source, fusion lag, WS clients, geofence latency, upstream errors); alert rules ทั้งหมดอยู่ใน compose profile `observability`

### 5.10 Environments, Profiles & Branching

**หลักการ:** มี code ชุดเดียวทุก environment ความต่างทั้งหมดอยู่ใน **config (profile)** และ **adapters ที่เปิด/ปิดได้** ไม่มี code ที่มีอยู่แค่ใน branch ใด branch หนึ่ง ทำให้ core ที่ test ผ่านบน development เป็นตัวเดียวกับที่ขึ้น production

**Branches (ใช้เลื่อนขั้นเท่านั้น):**

```text
feat/T-xxx ──► develop ──PR──► enterprise_test ──PR──► main (prod, tag vX.Y.Z)
                  ▲                                      │
                  └──────────── hotfix/* ◄───────────────┘
```
- merge ไปทางเดียว ส่วน hotfix แตกจาก `main` แล้ว merge กลับลง `develop`
- **Build once, promote the same image:** image ติด tag ตาม commit SHA แล้วนำ image เดิมไป deploy ที่ test และ prod
- หน้าเว็บอ่าน runtime config จาก `GET /api/v1/config/public` (ไม่ bake ค่า env ตอน build)

**Profiles (`APP_PROFILE`):**

| ส่วน | `development` | `enterprise_test` / `production` |
|---|---|---|
| Tracks | simulator + OpenSky / adsb.lol | own receivers + commercial feed (free เปิดได้เป็นครั้งคราว) |
| Basemap | OSM / CARTO | ArcGIS MapServer ภายใน |
| Auth | local accounts | local → Entra ID (local เหลือแค่ break-glass) |
| Weather | Open-Meteo / RainViewer | เหมือนกัน (ผ่าน egress allowlist) |
| Notifications | log + Mailpit | SMTP / Teams / LINE ขององค์กร |
| Observability | structured logs | Prometheus / Grafana / Loki |
| Network / TLS | localhost, dev cert | internal domain, VPN-only, internal CA |

- **Enterprise adapters เป็น plug-in:** ปิดอยู่ใน development และ adapter ที่ยังไม่ได้ทำไม่ขวาง core
- **Startup guards:** ถ้า `APP_PROFILE=production` แล้วเปิด simulator, OpenAPI docs, debug, dev cert หรือ default/weak secrets ไว้ app จะไม่ยอม start
- **Compose:** `compose.yml` (base) + `compose.dev.yml` (Mailpit, seed data, dev cert) + `compose.enterprise.yml` (internal CA, observability profile)

---

## 6. Technical Spec Details

### 6.1 Data Schema (ERD แบบย่อ)

```text
users(id, email, display_name, password_hash?, auth_provider, external_id?, status, created_at, last_login_at)
roles(id, key)                     user_roles(user_id, role_id)
sessions → Redis
audit_log(id, ts, user_id, action, entity, entity_id, before jsonb, after jsonb, ip, request_id)   -- append-only

assets(id, domain, identifier UNIQUE(domain,identifier), callsign, name, asset_type, fleet_group, operator,
       last_geom geography(Point), last_ts, last_speed_kts, last_heading_deg, last_altitude_ft, last_source_id, meta jsonb)
       -- snapshot ล่าสุด (เขียนทุก N วินาที) เพื่อ warm-start Redis; ไม่มีตาราง history

data_sources(id, alias, adapter_kind, domain, endpoint_url, config jsonb, secret_enc, enabled, priority, poll_interval_s, last_ok_at, last_error)
geofences(id, name, description, geom geography, radius_nm?, source, rule_type, target_mode, target_values text[],
          max_speed_kts?, max_loiter_min?, severity, enabled, color, created_by, updated_at)
alerts(id, geofence_id, asset_id, rule_type, severity, reason, geom, opened_at, status, ack_by, ack_at, resolved_at)  -- retention 1y
gis_layers(id, name, kind, service_url?, style jsonb, visible_default, created_by)
gis_features(id, layer_id, geom geometry, props jsonb)         -- GIST index
basemaps(id, label, kind(arcgis_mapserver|xyz), url, attribution, is_default, theme)
bookmarks(id, owner_id NULL=shared, label, center geography(Point), zoom)
facilities(id, name, kind, geom, operator)
```

### 6.2 API Contract (`/api/v1`, OpenAPI 3.1 จาก FastAPI)

| กลุ่ม | Endpoints หลัก |
|---|---|
| auth | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `GET /auth/oidc/*` (Phase 4) |
| users | `GET/POST /users`, `PATCH/DELETE /users/{id}`, `PUT /users/{id}/roles` |
| tracks | `GET /tracks?bbox=&domain=` (snapshot), `GET /tracks/{id}` (รวม trail สั้น) |
| geofences | CRUD `/geofences`, `POST /geofences/import/shapefile` |
| alerts | `GET /alerts?status=`, `POST /alerts/{id}/ack`, `POST /alerts/{id}/resolve` |
| gis | CRUD `/gis/layers`, `POST /gis/arcgis/probe`, `GET /gis/layers/{id}/features?bbox=` |
| basemaps | CRUD `/basemaps` |
| bookmarks | CRUD `/bookmarks` |
| sources | CRUD `/sources`, `POST /sources/{id}/test`, `POST /sources/{id}/toggle` |
| weather | `GET /weather/wind`, `/weather/marine`, `/weather/radar` |
| audit | `GET /audit?entity=&user=&from=` |
| ops | `GET /healthz`, `GET /readyz`, `GET /metrics` |

**WS events (`/ws`):** `subscribe`, `unsubscribe` (client→server); `tracks.snapshot`, `tracks.delta`, `alert.new`, `alert.updated`, `source.status` (server→client)

### 6.3 Adapter Interface (Python)

```python
class TrackAdapter(Protocol):
    kind: Literal["commercial_ais", "commercial_adsb", "ais_nmea", "adsb_sbs",
                  "opensky", "adsb_v2", "simulator", "custom_json"]
    async def run(self, ctx: AdapterContext) -> None: ...   # poll หรือ stream, ส่งออกผ่าน ctx.emit()
    def health(self) -> AdapterHealth: ...                   # last_ok_at, last_error, msg_rate

class NormalizedTrack(BaseModel):
    source_id: str; domain: Literal["vessel", "helicopter"]; identifier: str  # MMSI / ICAO24
    ts: datetime; lat: float; lon: float
    speed_kts: float | None = None; heading_deg: float | None = None; altitude_ft: float | None = None
    callsign: str | None = None; name: str | None = None; nav_status: str | None = None
    destination: str | None = None
```
Fusion: key = `domain:identifier` เลือก source ตาม `priority` (receiver ของตัวเอง > commercial > free > simulator) และทิ้ง message ที่เก่ากว่าตัวล่าสุด

### 6.4 Geofence Rule Model
port จาก `src/types/tracking.ts` (`GeofenceZone`) และ `src/utils/geofenceEngine.ts` (state machine inside/enteredAt/lastAlertAt) ไปเป็น Python ใน `vtc_domain` โดยมีการเปลี่ยนแปลงดังนี้
- presence state เก็บใน Redis (`geofence:presence:{rule_id}:{asset_id}`)
- geometry ใช้ Shapely (prepared geometries + STRtree) ซึ่งพอสำหรับ < 2k tracks โดยไม่ต้อง query PostGIS ทุก tick
- ใช้เวลาจริงแทน `simSpeedMultiplier`
- cooldown/dedupe ของ alert ปรับได้ต่อ rule
- พฤติกรรมต้องตรงกับ engine เดิม ตรวจด้วย fixture scenarios ชุดเดียวกัน

### 6.5 Configuration (env)

| Variable | ตัวอย่าง | หมายเหตุ |
|---|---|---|
| `APP_PROFILE` | development | `development` / `enterprise_test` / `production` กำหนด default และ startup guards (§5.10) |
| `API_PORT` | 8000 | |
| `DATABASE_URL` | postgresql+asyncpg://… | |
| `REDIS_URL` | redis://… | |
| `SESSION_SECRET` | (≥32 bytes) | บังคับต้องมี ถ้าไม่มีจะ start ไม่ได้ |
| `SECRETS_KEY` | (Fernet key) | เข้ารหัส credentials ของ data sources |
| `ALLOWED_ORIGINS` / `ALLOWED_HOSTS` | https://vtc.corp.internal | |
| `AUTH_PROVIDERS` | local,oidc | |
| `OIDC_ISSUER` / `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | | Phase 4 |
| `EGRESS_ALLOWLIST` | api.open-meteo.com,… | ปลายทาง internet |
| `INTERNAL_ALLOWLIST` | gis.corp.internal:443,10.1.2.3:10110 | ArcGIS ภายใน และ receivers |
| `HTTPS_PROXY` | | egress proxy ขององค์กร (ถ้ามี) |
| `FEATURE_SIMULATOR` | false | เปิดได้เฉพาะ dev/test |
| `TRAIL_MINUTES` | 30 | |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | | |

---

## 7. Quality & Engineering Standards
- **Python:** ruff (lint + format), mypy --strict, pytest + pytest-asyncio, testcontainers (PostGIS/Redis จริง) สำหรับ integration, coverage gate
- **Web:** ESLint (typescript-eslint strict), Prettier, `tsc --noEmit`, Vitest, Playwright E2E
- **Shared fixtures:** `packages/fixtures/*.json` (ระยะทาง, bearing, point-in-polygon, area, coord format, geofence scenarios) รันทั้ง pytest และ Vitest เพื่อกันไม่ให้สูตรสองภาษาให้ผลต่างกัน
- **Contract:** CI generate TS client จาก OpenAPI แล้ว fail ถ้าไฟล์ที่ commit ไว้ไม่ตรง
- **Load:** Locust (REST + WebSocket)
- **CI:** python (ruff, mypy, pytest) + web (lint, typecheck, vitest, build) → build images → (optional) Trivy/pip-audit/pnpm audit
- **Git:** trunk-based, PR + review, conventional commits
- **ADRs:** `docs/adr/NNNN-*.md` สำหรับการตัดสินใจหลัก (Python stack, Leaflet, no-history, network model)
- **Definition of Done:** ผ่าน acceptance criteria, มี tests, CI เขียว, docs/ADR อัปเดต, ผ่าน `audit-agent` ถ้าแตะ security/server/data

---

## 8. Phased Roadmap (Core first, 1 dev + AI agents)

แบ่งเป็น 2 track ที่ทำต่อกัน (ไม่ใช่ 2 branch):
- **Core track** รันบน `development` profile ด้วย open source/free data ทั้งหมด จึง**ไม่ต้องรอคำตอบใน §9.3**
- **Enterprise track** เสียบ adapters และ infrastructure ขององค์กรเข้ากับ core เดิม

| Track | Phase | เป้าหมาย | Tickets | Exit criteria |
|---|---|---|---|---|
| Core | **C0 Foundation** | repo, polyglot monorepo, domain ใน Python + fixtures, CI, compose, profiles | T-001 – T-007 | `make lint typecheck test` เขียว, `make up` (dev profile) รันได้, `vtc_domain` coverage ≥ 90%, startup guards ทำงาน |
| Core | **C1 Backend core** | FastAPI, DB, local auth, RBAC, audit, port API เดิม, web login | T-101 – T-110 | ฟีเจอร์เดิมทำงานผ่าน api ใหม่, config persist, audit ครบ, ผ่าน `audit-agent` |
| Core | **C2 Frontend refactor** | UI modular, configurable basemap (OSM/CARTO) | T-301 – T-304 | ไม่มี component > 400 LOC, config ใช้ร่วมกันได้ข้าม browser |
| Core | **C3 Live data & alerts** | ingest framework, simulator, free APIs, fusion, WebSocket, geofence ฝั่ง server, Leaflet perf, i18n, E2E | T-201 – T-203, T-206 – T-208, T-305 – T-308 | **Core done:** demo ครบบน development profile, 2k tracks (sim) ≥ 30 fps, WS p95 < 2 s, E2E ผ่าน |
| Enterprise | **E1 Environment** | enterprise_test host, VPN-only, internal CA, promote image, ArcGIS ภายใน | T-408, T-407 | image เดียวกับ develop ขึ้น enterprise_test ได้, basemap ภายในแสดงผล |
| Enterprise | **E2 Enterprise integrations** | own receivers, commercial feed, Entra ID, notification channels | T-204, T-205, T-401, T-403 | ข้อมูลจริงไหลเข้า, SSO ใช้ได้, alert ส่งถึงช่องทางองค์กร |
| Enterprise | **E3 Go-live readiness** | observability, runbooks, load test, security review | T-402, T-404 – T-406 | NFR ผ่านบน host จริง, ไม่มี security finding ระดับ High/Med ค้าง → promote ไป `main` |

**ลำดับการทำ (ทีละ ticket):** ดู [`docs/tickets/README.md`](docs/tickets/README.md) § Execution order

---

## 9. Decisions, Risks & Open Questions

### 9.1 Decisions (ยืนยันโดยผู้ใช้)

| # | Decision | กระทบ |
|---|---|---|
| D1 | On-prem ก่อน, cloud ค่อยพิจารณาภายหลัง | §5.8 |
| D2 | Local accounts + RBAC ในช่วงพัฒนา → Azure AD (Entra ID) | T-103, T-401 |
| D3 | Data: commercial AIS/ADS-B + receiver ของตัวเอง/ระบบภายใน + free APIs สำหรับแสดงเป็นครั้งคราว | T-201–T-206 |
| D4 | Scale < 2k tracks, ผู้ใช้ ≤ 100 คน, คง Leaflet, basemap ใน production = ArcGIS MapServer ภายใน | T-304, T-305, T-407, T-405 |
| D5 | Greenfield polyglot monorepo | T-002 |
| D6 | Python (FastAPI) ทั้งฝั่ง server + React/TS UI; geofence อยู่ใน Python, measure อยู่ใน browser | T-003, T-101+ |
| D7 | 1 dev + AI agents | ลำดับ tickets |
| D8 | Server ออก internet ได้ (allowlist); แอปเข้าถึงได้เฉพาะ internal domain ผ่าน VPN จาก MD laptop | T-006, T-106, T-404 |
| D9 | ไม่มี history/replay (เป็นแอปแยก) และไม่ส่งข้อมูลให้แอปนั้น | §5.4, §6.1 |
| D10 | Tickets อยู่ใน `docs/tickets/` เป็นภาษาอังกฤษ | – |
| D11 | code ชุดเดียว + profiles; branches `develop` → `enterprise_test` → `main` ใช้เลื่อนขั้นเท่านั้น และ build once, promote the same image | §5.10, T-007 |
| D12 | Core = C0–C3 ด้วย open source/free data ให้เสร็จก่อน แล้วจึงทำ Enterprise track | §8 |

### 9.2 Risks

| Risk | Impact | Mitigation |
|---|---|---|
| ดูแล 2 ภาษา (Python + TS) ด้วย dev คนเดียว | กลาง | typed client generate จาก OpenAPI, shared fixtures, Makefile รวมคำสั่ง, ให้ AI agents ทำงานตาม ticket |
| สูตรคำนวณซ้ำ TS/Python ให้ผลต่างกัน | ต่ำ | shared fixtures ใน CI ทั้งสองฝั่ง |
| ราคาและ license ของ commercial feed | สูง | ตรวจสัญญาก่อนทำ T-205 |
| ข้อมูลอ่อนไหว (มี asset ของ Royal Thai Navy, PTTEP, Chevron ใน seed) | สูง | RBAC, VPN-only, audit; ไม่ใช้ข้อมูลจริงใน dev; อาจต้องกรองตาม fleet group |
| ArcGIS MapServer ภายในไม่รองรับ tile cache หรือ CORS | กลาง | proxy ผ่าน api/nginx ถ้าจำเป็น; ทดสอบใน T-407 ก่อน |
| Free APIs มี rate limit หรือ ToS ห้ามใช้เชิงพาณิชย์ | กลาง | เปิดแบบ on-demand/manual toggle และแสดง attribution |
| AIS/ADS-B ไม่ครอบคลุมทุกพื้นที่, ข้อมูลล่าช้า | กลาง | แสดงอายุข้อมูล (staleness) และแหล่งที่มาบนแผนที่ |

### 9.3 Open Questions
> คำถามทั้งหมดด้านล่างบล็อกเฉพาะ **Enterprise track** ส่วน Core track เดินหน้าได้เลย

1. จะใช้ commercial provider เจ้าไหน และเชื่อมต่อแบบไหน (REST/stream/ผ่าน VPN ของ provider) → บล็อก T-205
2. Receiver ของตัวเองส่งข้อมูลรูปแบบไหน (NMEA over TCP/UDP, SBS port 30003) อยู่ที่ host/port ไหน และมีกี่สถานี
3. URL และวิธี authenticate ของ ArcGIS MapServer ภายใน (token, Windows auth หรือ public ภายใน) และ spatial reference ที่ใช้ (3857 หรือ 4326/32647)
4. ต้องจำกัดการมองเห็นตาม fleet group/บริษัทหรือไม่
5. ต้องย้ายไป Entra ID เมื่อไร และใช้ App Roles หรือ Groups
6. ช่องทางแจ้งเตือนที่องค์กรใช้ (Teams, LINE Messaging API, email/SMTP)
7. Spec ของ on-prem host (CPU/RAM/disk, OS, Docker ที่อนุญาต) และ egress proxy ขององค์กร

---

## 10. Appendix

### 10.1 Glossary

| คำ | ความหมาย |
|---|---|
| AIS | Automatic Identification System: ระบบระบุตัวตนเรือ |
| ADS-B | Automatic Dependent Surveillance–Broadcast: ระบบรายงานตำแหน่งอากาศยาน |
| MMSI | Maritime Mobile Service Identity: รหัส 9 หลักของเรือ |
| ICAO24 | รหัส hex 24-bit ของอากาศยาน |
| NMEA 0183 | รูปแบบประโยคข้อความของ AIS (`!AIVDM`) |
| SBS / Beast | รูปแบบ output ของ ADS-B receiver (dump1090) |
| EEZ | Exclusive Economic Zone |
| PSV / AHTS | Platform Supply Vessel / Anchor Handling Tug Supply |
| Geofence rule types | `exclusion_breach` (ห้ามเข้า), `entry_exit` (เข้า/ออก), `speed_limit` (เกินความเร็ว), `loiter_limit` (อยู่นานเกิน) |
| ArcGIS MapServer | บริการแผนที่ของ Esri ที่ให้ tiles/export ผ่าน REST ใช้เป็น basemap ภายในองค์กร |
| MD laptop | laptop ที่องค์กรจัดการ (managed device) ซึ่งเข้า VPN ได้ |

### 10.2 Ticket Index
ดู [`docs/tickets/README.md`](docs/tickets/README.md)
