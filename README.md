# stikka-server

Server for [Stikka](https://github.com/stikka-factory/stikka-mqtt): hosts the web app, takes print jobs from browsers, and hands them to printer nodes (ESP32 boards running [stikka-esp32](https://github.com/stikka-factory/stikka-esp32)). It replaces the MQTT broker and Supabase.

```
Browser ──HTTPS──▶ Caddy ──▶ app (Fastify) ──▶ Postgres
                               ▲
ESP32 node ──WSS (dials out)───┘──▶ printer (USB host / TCP)
```

- Nodes connect **out** to the server over a WebSocket, so nothing needs opening at the printer's site.
- Each node has its own secret, issued once in exchange for a short **pairing code**.
- Print payloads are downloaded by the node over HTTPS, so large jobs can be streamed to the printer.
- Roll status comes from a sensor on the node (`ok` when there is none). Coordinates come from a Wi-Fi scan the node sends, looked up by the server.

## Deploying

Needs a host with Docker and a domain pointing at it (A/AAAA record).

```bash
git clone https://github.com/stikka-factory/stikka-server && cd stikka-server
cp .env.example .env      # set DOMAIN, POSTGRES_PASSWORD, ADMIN_TOKEN
docker compose up -d
```

Caddy fetches a Let's Encrypt certificate for `DOMAIN` on first start. The app runs database migrations itself on startup.

The image includes the web app (source vendored at `frontend/`, originally from [stikka-mqtt](https://github.com/stikka-factory/stikka-mqtt)) and serves it at `/`. Its settings come from the `APP_*` variables in `.env`.

Back up the `pg_data` and `app_data` volumes (`app_data` holds uploaded fonts), e.g. a nightly `docker compose exec postgres pg_dump -U stikka stikka`.

### Automatic updates

CI publishes a new image for every push to `main`. To have the server pick it up on its own, install a systemd timer once, from the checkout on the server:

```bash
sudo scripts/install-auto-update.sh
```

Every 5 minutes it runs `scripts/update.sh`, which pulls the app image and restarts the app only if the image changed (Caddy and Postgres are left alone), then deletes the old image. Migrations run when the new app starts, so every push to `main` that passes CI goes live unreviewed.

- Logs: `journalctl -u stikka-update`
- Update now: `sudo systemctl start stikka-update`
- Pause: `sudo systemctl stop stikka-update.timer` (`start` to resume; `disable --now` to stop it for good)

If the image on GHCR is private, run `sudo docker login ghcr.io` once with a token that can read packages.

## Adding a printer

1. Get a pairing code -- the web app's **Add a Printer** section (Add printer tab) does this with a button, or:
   ```bash
   curl -X POST https://$DOMAIN/api/pairing-codes \
     -H 'content-type: application/json' -d '{"name": "front-desk"}'
   # {"code":"K7Q-4MZ","name":"front-desk","expires_at":"..."}
   ```
2. Enter the server URL and the code in the node's setup page. Codes work once and expire after 15 minutes.
3. The node calls `POST /api/node/enroll`, stores the secret it gets back, and connects. It shows up in `GET /api/printers` straight away.

Re-pairing the same board keeps its name and history and retires the old secret. `DELETE /api/printers/:id` revokes a node and closes its connection.

## Development

```bash
npm install
cp .env.example .env    # set ADMIN_TOKEN; GEO_PROVIDER=none is fine locally
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
# app on http://localhost:3000, Postgres on localhost:5432
```

Or run the app outside Docker against any Postgres:

```bash
DATABASE_URL=postgres://... ADMIN_TOKEN=dev-admin-token-1234567 npm run dev
```

**Mock node:** a software node that speaks the real protocol and writes jobs to files instead of printing.

```bash
npm run mock-node -- --server http://localhost:3000 --code K7Q-4MZ   # first run enrolls
npm run mock-node -- --server http://localhost:3000 --roll low       # later runs reuse .mock-node.json
```

**Tests** need a Postgres database they may wipe:

```bash
TEST_DATABASE_URL=postgres://stikka@127.0.0.1:5432/stikka_test npm test
```

**Moving from Supabase:** `npm run import-supabase` copies fonts and print stats over (see `scripts/import-supabase.ts`). Printers are not imported; they enroll again when they get the new firmware.

## API

Open to anyone with the link (same as today's app):

| Method | Path | |
| --- | --- | --- |
| GET | `/api/printers` | All nodes with status, roll, location, `details`, `firmware`, `firmware_env` and the last `update` |
| POST | `/api/jobs` | `{node_id, payload_type, payload_encoding, payload, copies?}`, same payload shapes the frontend already builds |
| GET | `/api/jobs/:id` | Job status |
| GET | `/api/stats` | Print counters: `{total, unassigned, printers: {<node_id>: counts}}`. `unassigned` holds prints from before per-printer tracking |
| POST | `/api/stats/record` | `{kind, node_id?}` (`cat`, `dog`, `nametag`, `upload`, `webcam`, `none`), sent by the web app after a print; counted against that printer (404 for an unknown one) |
| GET | `/config.json` | Web app settings, from the `APP_*` env vars and the Admin tab |
| GET, POST | `/api/fonts` | List fonts / upload one (multipart, `file` and optional `name`); files served under `/uploads/fonts/` |
| WS | `/api/ws` | Live updates: `snapshot`, `printer.updated`, `printer.removed`, `job.updated`, `stats.updated`, `fonts.updated` |
| POST | `/api/pairing-codes` | `{name?}` → one-time code; pairing a printer is self-service, rate-limited |

Admin (`Authorization: Bearer $ADMIN_TOKEN`), for managing an already-enrolled node:

| Method | Path | |
| --- | --- | --- |
| PATCH | `/api/printers/:id` | `{name}`; pushed to the node |
| DELETE | `/api/printers/:id` | Revoke |
| PUT, DELETE | `/api/printers/:id/location` | Pin `{lat, lon}` by hand / go back to Wi-Fi location |
| GET | `/api/admin/firmware` | Firmware images this server can push: `env`, `version`, `size`, `sha256`, `url` |
| GET | `/api/admin/logs?after=<seq>` | The last 1000 log lines kept in memory (`entries`: `seq`, `time`, `level`, `msg`, `printer`) and `last`, the seq to pass as `after` next time |
| POST | `/api/printers/:id/firmware` | Update the node to the image for its build (`{env}` only for nodes that don't report one); 409 if offline or already updating |

Node (`Authorization: Bearer <node_id>.<node_secret>`):

| Method | Path | |
| --- | --- | --- |
| POST | `/api/node/enroll` | `{code, chip_id?, firmware?}` → `{node_id, node_secret, name, ws_url}` (no auth, rate-limited) |
| WS | `/api/node/ws` | The node protocol, below |
| GET | `/api/node/jobs/:id/payload` | Raw job bytes, `x-payload-sha256` header |

## Node protocol (v1)

Every WebSocket message is a JSON object with `v` (1), `type`, `id` and `ts` (ISO 8601). Unknown fields are ignored. [`src/protocol.ts`](src/protocol.ts) holds the schemas and is the reference for the firmware.

| Direction | `type` | |
| --- | --- | --- |
| node → server | `hello` | After connecting: `firmware`, `firmware_env`, `chip_id`, `printer`, optional `name`, `details` (free text), `location_mode` (`auto` \| `fixed` with `location: {lat, lon}` \| `off`) |
| node → server | `status` | On every change and at least every 60 s: `state`, `error`, `printer`, `roll`, `node`, optional `name` |
| node → server | `job.update` | `job_id`, `status` (`accepted`, `downloading`, `printing`, `done`, `failed`), `message` |
| node → server | `wifi.scan` | `aps: [{bssid, rssi, channel?}]`, on boot and daily |
| server → node | `welcome` | `node_id`, `name`, `server_time`, `ping_interval_s` |
| server → node | `job.offer` | `job_id`, `payload_type`, `payload_size`, `payload_sha256`, `payload_url`, `copies`, `expires_at` |
| node → server | `firmware.update.status` | `status` (`downloading` \| `flashing` \| `rebooting` \| `failed`), `version`, `message?` |
| server → node | `config.set` | `name` |
| server → node | `firmware.update` | `version`, `url`, `sha256`, `size`: download, verify, flash the next OTA slot, reboot |
| server → node | `status.request` | Send a fresh `status` |

```json
{
  "v": 1, "type": "status", "id": "8c1e…", "ts": "2026-10-26T19:40:12Z",
  "name": "front-desk",
  "state": "idle",
  "error": null,
  "printer": { "protocol": "zpl", "method": "network", "connected": true, "dpi": 203 },
  "roll": { "state": "ok", "source": "sensor" },
  "node": { "firmware": "1.4.0", "uptime_s": 86400, "rssi_dbm": -61 }
}
```

- `roll.source` is `sensor` when a roll sensor is fitted, otherwise `default` with `state: "ok"`.
- A name sent by the node (renamed in its own web UI) is accepted unless another printer has it; then the server answers with `config.set` carrying the current name.
- The server pings every `PING_INTERVAL_S` (20 s). A node that sends nothing (no pong, no message) for three pings in a row is dropped and marked offline. Only one connection per node is kept; a new one replaces the old.
- A job whose download fails (`download failed`, `download incomplete`, `checksum mismatch`, `could not open payload connection`) is sent again as a new job, up to three attempts in all. Nothing was printed, so this can't print twice. A new job id is needed because nodes ignore ids they have already handled.
- Jobs not picked up within `JOB_TTL_S` (5 min) expire instead of printing late. Pending jobs are offered again on reconnect, so nodes must ignore a `job_id` they have already printed.
- Location: with `location_mode: auto` the node sends a Wi-Fi scan and `GEO_PROVIDER=beacondb` (free, no key) or `google` (`GEO_API_KEY`) turns it into coordinates; a list such as `beacondb,google` tries them in order. A node can instead report fixed coordinates (`fixed`) or none (`off`). Precedence: a pin set by hand in the web app, then node-side coordinates, then Wi-Fi. Scans from a printer located by hand are not looked up; with `BEACONDB_SUBMIT=true` they are submitted to beaconDB with that location, so beaconDB learns the networks around it.
- Remote firmware updates (Admin > Printers): the images are the build output of stikka-esp32's `scripts/build-firmware.sh`, vendored in `frontend/public/firmware` and served at `/firmware`. The node reports the build it runs (`firmware_env`) and is offered that build's image. It checks the sha256 before the new slot becomes bootable, waits for running prints to finish, and confirms by reconnecting with the new version. Only nodes running firmware that reports `firmware_env` can be updated this way; flash older ones once over USB.
