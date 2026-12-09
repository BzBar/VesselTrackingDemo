# Run on a plain Windows PC (no Docker, no login)

One process: the API, the worker and the web app on <http://127.0.0.1:8000>. Data is a SQLite file;
live positions and caches live in memory and start empty after every restart.
The same runs on macOS/Linux with `make local`.

## Install once

1. **uv** (fetches Python): `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`
2. **Node.js LTS** from <https://nodejs.org> (only to build the web app; not needed afterwards).
3. Get the repository (zip or `git clone`).

## First run

Double-click `start.cmd` in the repository root. It runs `uv sync`, builds the web app if
`apps\web\dist` is missing or older than its sources, writes random secrets to `.env.local`
(never printed), starts `vtc-local` and opens the browser. Stop with Ctrl+C in the window.

On the first start the database gets the demo geofences, sector bookmarks and basemaps, plus a
disabled **Simulator (seed fleet)** source: enable it in the sources tab to see moving tracks.

## Where data lives

- Database: `%LOCALAPPDATA%\VesselTracking\vtc.db` (change the folder with `VTC_DATA_DIR`, or the
  whole URL with `DATABASE_URL=sqlite+aiosqlite:///C:/path/vtc.db`).
- Settings: `.env.local` in the repository root (`KEY=value` lines; real environment variables win).
  `API_PORT` changes the port.

## Your own hosts (SIMS API, identity provider)

The server only calls hosts on an allowlist (SSRF protection). Built in: the weather and ADS-B
feeds, `stream.aisstream.io` and `login.microsoftonline.com` (Azure sign-in). Add your own in
`.env.local` (restart afterwards):

```
# Internet hosts, added to the built-in ones (exact name or *.suffix):
EGRESS_ALLOWLIST_EXTRA=sims.example.com,*.example.com
# Hosts on your own network or this PC (private IPs), always host:port:
INTERNAL_ALLOWLIST=10.0.0.5:8443,127.0.0.1:9000
```

Internet hosts need `https://`. A host on `INTERNAL_ALLOWLIST` may use plain `http://`.
Setting `EGRESS_ALLOWLIST` itself replaces the built-in list: prefer `EGRESS_ALLOWLIST_EXTRA`.

## SIMS vessel API with OAuth (API Adapters tab)

1. Add the hosts of the SIMS API and of the identity provider as above (if they are not Azure's).
2. Sources tab, type **SIMS vessel API**: endpoint URL, poll interval (default 3 s, minimum 1 s),
   how to read `RECORD_TIME` (default: read the clock as UTC and ignore the given offset;
   `18:49:28-06:00` is shown as 01:49:28 Bangkok time on the next day), and the login:
   - **No login**, or **client credentials** (token URL, client ID, client secret), or
   - **Sign-in in the browser** (authorization code with PKCE): client ID, scope (add
     `offline_access` to get a refresh token), authorize URL and token URL, or one OIDC discovery URL.
3. Browser sign-in: **Add** saves the source (disabled). Register the redirect URI shown in the
   source's card (one fixed URI for all sources: `http://127.0.0.1:8000/api/v1/sources/oauth/callback`,
   same origin as the app; you can register it before creating any source) at the identity provider, press **Connect**, sign in, then enable the source.
   The card shows *Connected* or *Needs reconnect* (the refresh token was rejected: press
   **Reconnect**). Changing the client, token URL or login mode forgets the stored sign-in.
4. The client secret and the refresh token are stored encrypted with `SECRETS_KEY` (from `.env.local`)
   and are never shown again. Do not delete `.env.local` unless you also reset the database.
   Tokens are not logged. Do not paste tokens into the alias or URL fields.

## Reset data

Stop the app, delete `%LOCALAPPDATA%\VesselTracking\vtc.db` (and the `-wal` / `-shm` files next to
it), start again. Delete `.env.local` too to get new secrets.

## Update

`git pull`, then `start.cmd`. A database file made by an older schema is upgraded on start
with its data kept; the old file is copied first to `vtc.db.bak-v<old>` (last 3 kept). If the upgrade
fails, the file stays as it was and the message names the backup. A file from a newer version is
refused: start the newer app or reset the file as above.

## Troubleshooting

- `uv is not installed`: run the install command above, open a new window.
- `Node.js is needed once`: install Node LTS, run `start.cmd` again.
- `The web app is not built`: run `corepack pnpm install` then `corepack pnpm --filter @vtc/web build`.
- `address already in use`: another program uses port 8000; set `API_PORT=8001` in `.env.local`.
- `schema version`: the file is newer than this app (start the newer app or reset it), or an upgrade failed (the message names the backup).
- The app listens on `127.0.0.1` only: other PCs cannot reach it.
