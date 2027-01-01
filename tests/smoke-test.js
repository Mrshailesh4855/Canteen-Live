'use strict';
/* Smoke test: boots server on a temp DB and runs the full order flow. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 3457;
const BASE = `http://127.0.0.1:${PORT}`;
const dbPath = path.join(os.tmpdir(), 'canteenlive-test-' + Date.now() + '.json');
let passed = 0;
function check(name, cond) {
  if (!cond) throw new Error('FAILED: ' + name);
  passed++; console.log('  ✔', name);
}
async function req(p, opts = {}) {
  const r = await fetch(BASE + p, { headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, ...opts });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
let staff = { 'x-staff-pin': '246810' };

(async () => {
  const srv = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production', PORT: String(PORT), DB_PATH: dbPath, CONFIG_PATH: dbPath + '-config.json', BACKUP_DIR: dbPath + '-backups' },
    stdio: 'ignore'
  });
  try {
    for (let i = 0; i < 40; i++) {
      try { const h = await req('/api/health'); if (h.body.ok) break; } catch (_) {}
      await new Promise(r => setTimeout(r, 200));
    }
    check('health endpoint', (await req('/api/health')).body.ok === true);

    // Production: no demo data, setup required first
    const cfg0 = await req('/api/config');
    check('first-run setup required', cfg0.body.setupComplete === false);
    const blocked = await req('/api/menu');
    check('API blocked before setup', blocked.status === 409);
    const weak = await req('/api/setup', { method: 'POST', body: JSON.stringify({ canteenName: 'Test Canteen', pin: '123456' }) });
    check('weak PIN rejected in setup', weak.status === 400);
    const setup = await req('/api/setup', { method: 'POST', body: JSON.stringify({ canteenName: 'Test Canteen', pin: '246810', includeDefaultMenu: true }) });
    check('setup completes', setup.status === 201);
    const again = await req('/api/setup', { method: 'POST', body: JSON.stringify({ canteenName: 'X', pin: '999999' }) });
    check('setup cannot run twice', again.status === 409);
    const emptyQueue = await req('/api/staff/orders', { headers: staff });
    check('no demo orders in production', emptyQueue.body.orders.length === 0);

    const menu = (await req('/api/menu')).body.menu;
    check('default menu loaded by setup choice', menu.length >= 12);
    const dosaStock = menu.find(m => m.id === 'm1').stock;

    const bad = await req('/api/orders', { method: 'POST', body: JSON.stringify({ customerName: 'X', phone: '123', items: [{ id: 'm1', qty: 1 }] }) });
    check('invalid phone rejected', bad.status === 400);

    const placed = await req('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ customerName: 'Test Student', phone: '9998887776', payment: 'UPI', pickup: 'ASAP', items: [{ id: 'm1', qty: 2 }, { id: 'm14', qty: 1 }] })
    });
    check('order placed with token', placed.status === 201 && /^C-\d+$/.test(placed.body.order.token));
    check('total includes GST', placed.body.order.total === placed.body.order.subtotal + placed.body.order.gst);
    const oid = placed.body.order.id;

    const menu2 = (await req('/api/menu')).body.menu;
    check('stock decremented', menu2.find(m => m.id === 'm1').stock === dosaStock - 2);

    const mine = (await req('/api/orders?phone=9998887776')).body.orders;
    check('student sees own order', mine.length === 1 && mine[0].status === 'PLACED');

    const noPin = await req('/api/staff/orders');
    check('staff route needs PIN', noPin.status === 401);
    const queue = (await req('/api/staff/orders', { headers: staff })).body.orders;
    check('staff sees live queue', queue.some(o => o.id === oid));

    for (const s of ['ACCEPTED', 'PREPARING', 'READY', 'COMPLETED']) {
      const r = await req(`/api/staff/orders/${oid}/status`, { method: 'PATCH', headers: staff, body: JSON.stringify({ status: s }) });
      check('status -> ' + s, r.body.order.status === s);
    }

    const over = await req('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ customerName: 'Test Student', phone: '9998887776', items: [{ id: 'm1', qty: 20 }, { id: 'm1', qty: 20 }] })
    });
    check('over-stock handled', [201, 409].includes(over.status));

    const stats = (await req('/api/stats')).body.stats;
    check('stats computed', typeof stats.revenueToday === 'number' && stats.ordersToday >= 1);

    const home = await fetch(BASE + '/');
    check('homepage serves', home.status === 200 && (await home.text()).includes('CanteenLive'));
    check('security headers present', home.headers.get('x-content-type-options') === 'nosniff' && !!home.headers.get('content-security-policy'));

    // v2: idempotency — same key twice = same order, no duplicate
    const idemOpts = {
      method: 'POST', headers: { 'Idempotency-Key': 'test-key-123' },
      body: JSON.stringify({ customerName: 'Test Student', phone: '9998887776', items: [{ id: 'm7', qty: 1 }] })
    };
    const first = await req('/api/orders', idemOpts);
    const second = await req('/api/orders', idemOpts);
    check('idempotency key prevents duplicate order', first.body.order.id === second.body.order.id && second.body.duplicate === true);

    // v2: staff login cookie session (RBAC)
    const login = await fetch(BASE + '/api/staff/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '246810' })
    });
    const cookie = login.headers.get('set-cookie') || '';
    check('staff login sets HttpOnly cookie', login.status === 200 && cookie.includes('HttpOnly') && cookie.includes('cl_staff='));
    const viaCookie = await fetch(BASE + '/api/staff/orders', { headers: { Cookie: cookie.split(';')[0] } });
    check('cookie session opens staff queue', viaCookie.status === 200);
    const wrongPin = await req('/api/staff/login', { method: 'POST', body: JSON.stringify({ pin: '0000' }) });
    check('wrong PIN rejected', wrongPin.status === 401);
    const changed = await req('/api/staff/change-pin', { method: 'POST', headers: staff, body: JSON.stringify({ currentPin: '246810', newPin: '135790' }) });
    check('staff PIN can be changed', changed.body.ok === true);
    const relogin = await req('/api/staff/login', { method: 'POST', body: JSON.stringify({ pin: '135790' }) });
    check('login works with new PIN', relogin.body.ok === true);
    staff = { 'x-staff-pin': '135790' };

    // v2: pagination + metrics + backup + compression
    const page = await req('/api/menu?limit=5&offset=0');
    check('menu pagination works', page.body.menu.length === 5 && page.body.pagination.hasMore === true);
    const metrics = await req('/api/staff/metrics', { headers: staff });
    check('metrics include p95 latency', typeof metrics.body.metrics.latencyMs.p95 === 'number' && metrics.body.metrics.requests > 0);
    const backup = await req('/api/staff/backup', { method: 'POST', headers: staff, body: '{}' });
    check('manual backup created', backup.body.ok === true);
    // v3.1: settings (canteen name + theme), menu image/edit, analytics
    const settings = await req('/api/staff/settings', { method: 'PATCH', headers: staff,
      body: JSON.stringify({ canteenName: 'Keystone Canteen', tagline: 'Fresh & fast', theme: 'purple' }) });
    check('canteen name + theme editable', settings.body.canteenName === 'Keystone Canteen' && settings.body.theme === 'purple');
    const cfg = await req('/api/config');
    check('public config shows new name/theme', cfg.body.canteenName === 'Keystone Canteen' && cfg.body.theme === 'purple');
    const badTheme = await req('/api/staff/settings', { method: 'PATCH', headers: staff, body: JSON.stringify({ theme: 'neon' }) });
    check('invalid theme rejected', badTheme.status === 400);
    const imgItem = await req('/api/staff/menu', { method: 'POST', headers: staff,
      body: JSON.stringify({ name: 'Misal Pav', price: 70, category: 'Snacks', stock: 20, image: 'https://example.com/misal.jpg' }) });
    check('menu item with image URL added', imgItem.status === 201 && imgItem.body.item.image.includes('misal.jpg'));
    const badImg = await req('/api/staff/menu', { method: 'POST', headers: staff,
      body: JSON.stringify({ name: 'Bad', price: 10, image: 'javascript:alert(1)' }) });
    check('unsafe image rejected', badImg.status === 400);
    const edited = await req('/api/staff/menu/' + imgItem.body.item.id, { method: 'PATCH', headers: staff,
      body: JSON.stringify({ price: 75, desc: 'Spicy misal with pav', rating: 4.9 }) });
    check('menu item fully editable', edited.body.item.price === 75 && edited.body.item.rating === 4.9);
    const analytics = await req('/api/staff/analytics', { headers: staff });
    const an = analytics.body.analytics;
    check('income analytics computed', an.income.allTime.collectedIncome > 0 && an.income.today.orders >= 1);
    check('rate analytics computed', an.rates.avgMenuPrice > 0 && an.rates.topRated.length > 0 && an.hourly.length === 24);
    check('payment + category analytics', an.payments.length > 0 && an.categoryRevenue.length > 0);

    // v4: QR connect info + public URL + PWA assets
    const connect = await req('/api/connect-info');
    check('connect-info gives QR urls', !!connect.body.currentUrl && Array.isArray(connect.body.lanUrls));
    const pub = await req('/api/staff/settings', { method: 'PATCH', headers: staff,
      body: JSON.stringify({ publicUrl: 'https://canteen.example.com' }) });
    check('public URL saved for QR anywhere access', pub.body.publicUrl === 'https://canteen.example.com');
    const connect2 = await req('/api/connect-info');
    check('QR will use public URL', connect2.body.publicUrl === 'https://canteen.example.com');
    for (const asset of ['/manifest.webmanifest', '/sw.js', '/qr.js', '/icon.svg']) {
      const r = await fetch(BASE + asset);
      check('PWA/QR asset serves: ' + asset, r.status === 200);
    }

    const gz = await fetch(BASE + '/api/menu', { headers: { 'Accept-Encoding': 'gzip' } });
    check('gzip compression applied', gz.headers.get('content-encoding') === 'gzip');

    console.log(`\nAll ${passed} checks passed ✅`);
  } finally {
    srv.kill();
    try { fs.unlinkSync(dbPath); } catch (_) {}
  }
})().catch(e => { console.error(e.message); process.exit(1); });
