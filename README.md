# 🍽️ CanteenLive — Real-Time Canteen Order System (Production)

Students order food from their phone, watch the order move **Placed → Accepted → Preparing → Ready**
live, and pick it up with a token + pickup code. Canteen staff see every order appear instantly in a
live queue. No crowd at the counter, no shouting names, no guessing the wait.

**Production build: no demo data, no default PIN.** First run asks for your canteen name and lets
you create the staff PIN (stored hashed). See **DEPLOYMENT.md** for Docker / cloud / HTTPS setup.

## ▶️ Run it

**Requirement:** Node.js 20+ (https://nodejs.org). Run `npm install` for the Amplify deployment toolchain; local server execution itself remains dependency-free.

- **Windows:** double-click `start.bat`
- **Mac/Linux:** `./start.sh`
- **Docker:** `docker compose up -d --build`
- Open **http://localhost:3000** → complete the one-time setup → done.

Same Wi-Fi phones: open `http://<your-laptop-IP>:3000` on any phone. Students and staff stay in sync live.

## ✨ Features

### Student
- Live menu with **food photos**: search (debounced), categories, veg filter, sorting, real stock counts
- **🎨 6 themes** (Sunset Orange, Fresh Green, Royal Purple, Ocean Blue, Rose Red, Midnight Dark) — tap Theme in the header
- Cart with GST breakup, UPI/Cash/Card, pickup time, kitchen note
- Token + pickup code + ETA from the live queue; idempotency key prevents duplicate orders
- Real-time tracking timeline, ready alert with sound + browser notification
- Cancel (before preparing), reorder, print receipt
- Live wait time, queue size, rush level

### Staff (PIN login, secure cookie session)
- Live Kanban queue: Placed → Accepted → Preparing → Ready, new-order bell
- Waiting time + LATE highlight, search, one-click status (optimistic UI)
- Stats: orders, revenue, avg prep time, rush; most-ordered chart
- Menu & stock control — **add/edit items with photo upload (auto-resized) or image URL**, price, stock, rating
- **⚙️ Canteen Settings** — edit canteen name, tagline and the default theme for all students (live for everyone)
- **💰 Income & rate analytics** — collected/booked income (today/week/month/all-time), avg order value,
  payment split, hourly sales + peak hour, last-7-days revenue, category revenue, top items by income,
  avg menu price, price range, category avg prices, top-rated items, completion/cancellation rates
- Change PIN, manual backup, metrics (p95 latency), order history

### Engineering
- **Real-time:** Server-Sent Events push every change instantly (no polling)
- **Fast:** cache + ETag, Brotli/gzip, pagination, skeleton loaders, animations everywhere
- **Secure:** scrypt-hashed PIN, signed HttpOnly SameSite session, RBAC, rate limiting,
  security headers + CSP + HSTS (HTTPS), input validation, no default credentials
- **Reliable:** atomic JSON persistence, automated rotating backups, structured JSON logs,
  request IDs, graceful shutdown, health endpoint, integration tests (`npm test`)
- **Deployable:** Dockerfile + compose with persistent volume, env config, Nginx/HTTPS guide

## 🗂 Structure
```
canteen-live/
├── server.js            # API + SSE real-time + security + backups + metrics
├── public/              # Student + Staff UI (animated, responsive)
├── data/                # db.json, config.json, backups/  (created on first run)
├── scripts/             # backup.js, restore-backup.js
├── tests/smoke-test.js  # npm test
├── Dockerfile / docker-compose.yml / .env.example
├── DEPLOYMENT.md        # Production deployment guide
└── PROJECT_NOTES.md     # Synopsis, architecture, viva Q&A
```

## 🔌 API
| Method | Route | Who | Purpose |
|---|---|---|---|
| GET | `/api/config` | Public | Setup status + canteen name |
| POST | `/api/setup` | First run only | Create canteen + staff PIN |
| GET | `/api/menu` | Student | Live menu + stock (ETag, pagination) |
| POST | `/api/orders` | Student | Place order (Idempotency-Key supported) |
| GET | `/api/orders?phone=` | Student | My orders |
| POST | `/api/orders/:id/cancel` | Student/Staff | Cancel + release stock |
| GET | `/api/stats` · `/api/events` | Public | Live stats · SSE stream |
| POST | `/api/staff/login` · `/logout` | Staff | Secure cookie session |
| GET | `/api/staff/orders` | Staff | Live queue |
| PATCH | `/api/staff/orders/:id/status` | Staff | Accept/Prepare/Ready/Complete |
| POST/PATCH/DELETE | `/api/staff/menu[/:id]` | Staff | Menu & stock control |
| POST | `/api/staff/change-pin` · `/backup` | Staff | PIN rotation · manual backup |
| PATCH | `/api/staff/settings` | Staff | Canteen name, tagline, default theme |
| GET | `/api/staff/analytics` | Staff | Income + rate analytics |
| GET | `/api/staff/metrics` · `/api/health` | Staff/Public | p95 latency etc. · health |

## 🎨 Design system (v3.2)
- **Visual hierarchy** — type scale (hero → section → body → eyebrow labels), spacing rhythm, one primary action per area
- **12-column grid** — hero 7/5, menu 8 + cart 4, food cards span 4, staff queue 3×4, analytics 6/6; collapses cleanly on tablet/mobile
- **One accent colour** — every shade/gradient is derived from a single `--accent` token per theme
- **WebGL hero** — custom fragment shader (animated accent blobs + grain) that reacts to the mouse,
  recolours with the theme, pauses off-screen, and falls back to the CSS gradient without WebGL
- **Stagger reveal** — cards/stats cascade in with per-item delay via IntersectionObserver
- **Scroll-linked motion** — accent progress bar, shrinking header, hero parallax, back-to-top button
- **Micro-interactions** — button ripple/shine, tab underline slide, 3D card tilt, fly-to-cart,
  badge bounce, focus rings, custom scrollbar/selection in the accent colour

## 📷 QR Connect + Save for Future (v4)
- Header → **📷 QR Connect**: QR code generated locally in the browser (own QR encoder in
  `public/qr.js`, verified module-for-module against the reference implementation — no external service).
- Staff can **download the QR / print a poster** for the canteen counter; students scan and order.
- **Same Wi-Fi problem solved honestly:** a QR only opens a link. If the server runs on a laptop,
  the phone still needs the same Wi-Fi (QR uses the laptop's LAN address automatically).
  Deploy online once, set **Public URL** in Canteen Settings, and the QR then works from
  **anywhere — mobile data included, no Wi-Fi needed**.
- **Save for future:** 📲 Save App installs CanteenLive to the home screen (PWA + service worker),
  and ⭐ Save for Future stores the canteen in the student's saved list (QR Connect → Saved canteens),
  auto-saved on first visit.

## 🎨 v4 complete redesign
New style from scratch: cream paper + ink borders + offset shadows, serif display type,
floating pill header, ink cart panel, editorial hierarchy, 12-column grid, one accent colour,
WebGL hero, stagger reveal, scroll-linked motion and micro-interactions throughout.

## 🎨 v5 reference-inspired style
Restyled using https://adamperlis.com/ as a visual reference (original implementation, no copied
assets/content): warm-white canvas, greige panels, hairline borders, small regular-weight
sentence-case type, numbered circular section chips (01/02/03/04), liquid-chrome primary pill
button, glass floating nav, pastel status pills, mono terminal pill, stat rows with
right-aligned tabular values, squircle food visuals and soft diffuse shadows.
All features (QR connect, save-for-future PWA, themes, analytics, WebGL hero, stagger,
scroll-linked motion, micro-interactions) remain working.

## ☁️ AWS deployment
See [AWS_DEPLOYMENT.md](AWS_DEPLOYMENT.md) for the EC2 + Docker + EBS deployment path, HTTPS/SSE proxy setup, and backup guidance.
# Amplify deployment

The recommended production path is GitHub → AWS Amplify Hosting. The checked-in `amplify/` backend provisions the Lambda REST API and DynamoDB state store during the Amplify build. Follow [AMPLIFY_DEPLOYMENT.md](AMPLIFY_DEPLOYMENT.md) and use the repository root containing this README.
