# CanteenLive — Production Deployment Guide

No demo data. No default PIN. First run asks you to set the canteen name and create a staff PIN
(stored hashed with scrypt). Orders, menu, stock and config persist in `data/`.

## Option A — Docker (recommended for a real server)
```bash
docker compose up -d --build
```
Open `http://your-server:3000`, complete first-run setup. Data lives in the `canteen-data` volume
and survives restarts/rebuilds. Health check: `GET /api/health`.

## Option B — Node.js directly (laptop / VPS)
```bash
NODE_ENV=production node server.js        # Linux/Mac
# Windows: double-click start.bat, or:  set NODE_ENV=production && node server.js
```
Requires Node.js 16+. Zero dependencies — nothing to install.

## Option C — Cloud (Render / Railway / Fly.io)
- Build command: *(none)* · Start command: `node server.js`
- Environment: `NODE_ENV=production`
- **Important:** attach a persistent disk/volume mounted at `data/` (or set `DB_PATH`,
  `CONFIG_PATH`, `BACKUP_DIR` to the persistent path). Without it, orders/config reset on redeploy.
- The platform's HTTPS gives you secure cookies + HSTS automatically.

## HTTPS with Nginx (own VPS + domain)
```nginx
server {
  listen 443 ssl;
  server_name canteen.yourcollege.edu;
  # ssl_certificate ... (use Let's Encrypt / certbot)
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_buffering off;          # required for real-time SSE
    proxy_read_timeout 1h;
  }
}
```

## Configuration (environment variables)
| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | Server port |
| `NODE_ENV` | — | Set `production` on a real server |
| `STAFF_PIN` | — | Optional; overrides setup PIN (min 6 chars in production) |
| `SESSION_SECRET` | auto-generated | Optional; min 32 chars if set |
| `DB_PATH` / `CONFIG_PATH` / `BACKUP_DIR` | `data/…` | Persistent storage locations |

See `.env.example`.

## Backups & restore
- Automatic rotating backups in `data/backups/` (boot, every 15 min, on changes; keeps latest 10).
- Manual: `node scripts/backup.js` or staff API `POST /api/staff/backup`.
- Restore: stop server → `node scripts/restore-backup.js data/backups/<file>.json` → start server.
- For real safety, also copy `data/` to another machine/cloud regularly.

## Operations
- Logs: structured JSON to stdout (collect with Docker/systemd/your host).
- Metrics (staff login): `GET /api/staff/metrics` — requests, errors, p50/p95/p99 latency, backups.
- Change staff PIN: Staff Dashboard → 🔑 Change PIN (or rotate `STAFF_PIN` env + restart).
- Update: pull new code, restart. `data/` is untouched.

## Production checklist
- [ ] `NODE_ENV=production`
- [ ] HTTPS enabled (secure cookies + HSTS turn on automatically)
- [ ] Persistent volume for `data/`
- [ ] Strong staff PIN set in first-run setup
- [ ] Backups copied off-server
- [ ] Menu prices/stock set to your real canteen menu
