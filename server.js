'use strict';
/*
 * CanteenLive — Real-Time Canteen Order System
 * Zero-dependency Node.js server (no npm install needed).
 * Real-time updates use Server-Sent Events (SSE).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const os = require('os');

const PORT = process.env.PORT || 3000;
const STAFF_PIN = process.env.STAFF_PIN || '';
const IS_PROD = process.env.NODE_ENV === 'production';
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data', 'db.json');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(path.dirname(DB_PATH), 'backups');
const VERSION = '5.0.0';
const CONFIG_PATH = process.env.CONFIG_PATH || path.join(path.dirname(DB_PATH), 'config.json');
if (IS_PROD && STAFF_PIN && (STAFF_PIN.length < 6 || ['1234','123456','000000','password'].includes(STAFF_PIN))) {
  console.error('FATAL: STAFF_PIN is too weak for production. Use at least 6 characters, not a common PIN.');
  process.exit(1);
}
if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.length < 32) {
  console.error('FATAL: SESSION_SECRET must be at least 32 characters.');
  process.exit(1);
}
function loadConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    cfg.theme = cfg.theme || 'orange';
    cfg.tagline = cfg.tagline || 'Skip the queue. Track live.';
    cfg.publicUrl = cfg.publicUrl || '';
    return cfg;
  } catch (_) {
    const cfg = { setupComplete: false, canteenName: 'CanteenLive', tagline: 'Skip the queue. Track live.', theme: 'orange', publicUrl: '', staffPinHash: null,
      sessionSecret: crypto.randomBytes(32).toString('hex'), createdAt: new Date().toISOString() };
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
    return cfg;
  }
}
let config = loadConfig();
function saveConfig() {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  const tmp = CONFIG_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_PATH);
}
const SESSION_SECRET = process.env.SESSION_SECRET || config.sessionSecret;
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return salt + ':' + hash;
}
function verifyStaffPin(pin) {
  if (!pin) return false;
  if (STAFF_PIN) {
    const a = Buffer.from(String(pin)), b = Buffer.from(STAFF_PIN);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (!config.staffPinHash) return false;
  const [salt, hash] = config.staffPinHash.split(':');
  const candidate = crypto.scryptSync(String(pin), salt, 64);
  return crypto.timingSafeEqual(candidate, Buffer.from(hash, 'hex'));
}
const WEAK_PINS = ['1234','123456','000000','111111','password','admin','12345678'];

/* --- Reliability / observability state --- */
const startedAt = Date.now();
const latencies = [];            // recent API latencies (ms) for p50/p95/p99
let requestCount = 0, errorCount = 0;
const rateBuckets = new Map();   // key -> {count, resetAt}
let menuCache = null, statsCache = null, statsCacheAt = 0;
let lastBackupAt = 0, backupFailures = 0, backupCircuitOpenUntil = 0;
const jobQueue = [];             // lightweight in-process job queue (backups etc.)
let jobRunning = false;

function log(level, msg, meta) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...(meta || {}) }));
}
function enqueueJob(name, fn) {
  jobQueue.push({ name, fn });
  if (!jobRunning) runJobs();
}
async function runJobs() {
  jobRunning = true;
  while (jobQueue.length) {
    const job = jobQueue.shift();
    try { await job.fn(); } catch (e) { log('error', 'job_failed', { job: job.name, error: e.message }); }
  }
  jobRunning = false;
}
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let b = rateBuckets.get(key);
  if (!b || now > b.resetAt) { b = { count: 0, resetAt: now + windowMs }; rateBuckets.set(key, b); }
  b.count++;
  return b.count <= limit;
}
function backupDb(reason) {
  if (Date.now() < backupCircuitOpenUntil) return null; // circuit breaker open
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const file = path.join(BACKUP_DIR, 'db-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
    fs.copyFileSync(DB_PATH, file);
    const files = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.json')).sort();
    while (files.length > 10) fs.unlinkSync(path.join(BACKUP_DIR, files.shift()));
    lastBackupAt = Date.now(); backupFailures = 0;
    log('info', 'backup_created', { reason, file: path.basename(file) });
    return file;
  } catch (e) {
    backupFailures++;
    if (backupFailures >= 3) backupCircuitOpenUntil = Date.now() + 60000;
    log('error', 'backup_failed', { error: e.message });
    return null;
  }
}
function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p / 100 * sorted.length))]);
}

const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'COMPLETED', 'CANCELLED'];
const ACTIVE = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];

function defaultMenu() {
  return [
    { id:'m1',  name:'Masala Dosa',        emoji:'🥞', category:'South Indian', price:60,  prepMins:8,  stock:40, veg:true,  rating:4.8, desc:'Crisp dosa, spiced potato, sambar & coconut chutney', available:true },
    { id:'m2',  name:'Idli Sambar (4 pc)', emoji:'🍥', category:'South Indian', price:40,  prepMins:5,  stock:50, veg:true,  rating:4.6, desc:'Soft steamed idlis with hot sambar and chutney', available:true },
    { id:'m3',  name:'Veg Biryani',        emoji:'🍛', category:'Main Course',  price:90,  prepMins:12, stock:30, veg:true,  rating:4.7, desc:'Dum-style veg biryani with raita and mirchi salan', available:true },
    { id:'m4',  name:'Chicken Biryani',    emoji:'🍗', category:'Main Course',  price:140, prepMins:14, stock:25, veg:false, rating:4.9, desc:'Fragrant chicken biryani with raita', available:true },
    { id:'m5',  name:'Paneer Butter Masala + 2 Roti', emoji:'🧀', category:'Main Course', price:120, prepMins:12, stock:20, veg:true, rating:4.8, desc:'Creamy paneer gravy with two butter rotis', available:true },
    { id:'m6',  name:'Dal Tadka + Rice',   emoji:'🍚', category:'Main Course',  price:80,  prepMins:10, stock:35, veg:true,  rating:4.5, desc:'Ghee tadka dal served with steamed rice', available:true },
    { id:'m7',  name:'Vada Pav',           emoji:'🍔', category:'Snacks',       price:25,  prepMins:4,  stock:80, veg:true,  rating:4.7, desc:'Mumbai-style vada pav with dry garlic chutney', available:true },
    { id:'m8',  name:'Samosa (2 pc)',      emoji:'🥟', category:'Snacks',       price:30,  prepMins:4,  stock:60, veg:true,  rating:4.6, desc:'Crisp samosas with tamarind and mint chutney', available:true },
    { id:'m9',  name:'Veg Hakka Noodles',  emoji:'🍜', category:'Chinese',      price:80,  prepMins:10, stock:28, veg:true,  rating:4.5, desc:'Wok-tossed noodles, crunchy vegetables, schezwan option', available:true },
    { id:'m10', name:'Veg Fried Rice',     emoji:'🍳', category:'Chinese',      price:75,  prepMins:9,  stock:28, veg:true,  rating:4.4, desc:'Smoky fried rice with spring onion', available:true },
    { id:'m11', name:'Grilled Veg Sandwich', emoji:'🥪', category:'Snacks',     price:50,  prepMins:6,  stock:32, veg:true,  rating:4.5, desc:'Triple-layer sandwich with mint mayo', available:true },
    { id:'m12', name:'Maggi Masala',       emoji:'🍝', category:'Snacks',       price:45,  prepMins:6,  stock:45, veg:true,  rating:4.6, desc:'Classic masala Maggi with vegetables', available:true },
    { id:'m13', name:'Cold Coffee',        emoji:'🧋', category:'Beverages',    price:60,  prepMins:5,  stock:40, veg:true,  rating:4.8, desc:'Blended cold coffee with chocolate drizzle', available:true },
    { id:'m14', name:'Masala Chai',        emoji:'☕', category:'Beverages',    price:15,  prepMins:3,  stock:100, veg:true, rating:4.7, desc:'Kadak masala chai, cutting style', available:true },
    { id:'m15', name:'Fresh Lime Soda',    emoji:'🍋', category:'Beverages',    price:35,  prepMins:3,  stock:50, veg:true,  rating:4.4, desc:'Sweet or salted fresh lime soda', available:true },
    { id:'m16', name:'Gulab Jamun (2 pc)', emoji:'🍮', category:'Desserts',     price:40,  prepMins:3,  stock:36, veg:true,  rating:4.8, desc:'Warm gulab jamun with rose syrup', available:true }
  ];
}

function freshDb() {
  // Production: start clean. No demo orders, no fake data.
  return { schemaVersion: 2, menu: [], orders: [], tokenSeq: 100, idempotency: {} };
}

function loadDb() {
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf8');
    const db = JSON.parse(raw);
    if (!Array.isArray(db.menu) || !Array.isArray(db.orders)) throw new Error('bad db');
    return db;
  } catch (_) {
    const db = freshDb();
    saveDb(db);
    return db;
  }
}

function saveDb(db) {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_PATH);
  menuCache = null; statsCache = null;
  if (Date.now() - lastBackupAt > 30000) enqueueJob('backup', () => backupDb('auto'));
}

let db = loadDb();
const sseClients = new Set();

function broadcast(type, payload) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(payload || {})}\n\n`;
  for (const res of sseClients) {
    try { res.write(msg); } catch (_) { sseClients.delete(res); }
  }
}

function stats() {
  if (statsCache && Date.now() - statsCacheAt < 2000) return statsCache;
  statsCache = computeStats(); statsCacheAt = Date.now();
  return statsCache;
}
function computeStats() {
  const today = new Date().toDateString();
  const todays = db.orders.filter(o => new Date(o.createdAt).toDateString() === today);
  const active = db.orders.filter(o => ACTIVE.includes(o.status));
  const completed = todays.filter(o => o.status === 'COMPLETED');
  const revenue = todays.filter(o => o.status !== 'CANCELLED').reduce((s, o) => s + o.total, 0);
  const prepTimes = completed.map(o => (new Date(o.updatedAt) - new Date(o.createdAt)) / 60000).filter(x => x > 0 && x < 180);
  const avgPrep = prepTimes.length ? Math.round(prepTimes.reduce((a, b) => a + b, 0) / prepTimes.length) : 11;
  const popular = {};
  for (const o of todays) if (o.status !== 'CANCELLED')
    for (const l of o.items) popular[l.name] = (popular[l.name] || 0) + l.qty;
  const topItems = Object.entries(popular).map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty).slice(0, 5);
  const queueAheadMins = active.filter(o => o.status !== 'READY').length * 3;
  return {
    activeOrders: active.length,
    preparing: active.filter(o => o.status === 'PREPARING').length,
    ready: active.filter(o => o.status === 'READY').length,
    completedToday: completed.length,
    ordersToday: todays.length,
    revenueToday: revenue,
    avgPrepMins: avgPrep,
    estimatedWaitMins: Math.max(5, Math.min(45, 6 + queueAheadMins)),
    rushLevel: active.length >= 10 ? 'High rush' : active.length >= 5 ? 'Moderate rush' : 'Low rush',
    topItems
  };
}

function etaFor(order) {
  const ahead = db.orders.filter(o =>
    ACTIVE.includes(o.status) && o.status !== 'READY' &&
    new Date(o.createdAt) < new Date(order.createdAt)).length;
  const base = Math.max(...order.items.map(l => l.prepMins || 8), 5);
  return Math.min(60, base + ahead * 3);
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 3e6) req.destroy(); });
    req.on('end', () => {
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a || '')), bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
/* Stateless signed staff session token (RBAC: role=staff), no server session store */
function signToken(role) {
  const payload = Buffer.from(JSON.stringify({ role, exp: Date.now() + 8 * 3600 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (!timingSafeEqual(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp > Date.now() ? data : null;
  } catch (_) { return null; }
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
const isStaff = req =>
  verifyStaffPin(req.headers['x-staff-pin']) ||
  (verifyToken(parseCookies(req).cl_staff) || {}).role === 'staff';
const clean = (v, max) => String(v == null ? '' : v).trim().slice(0, max || 120);

const THEMES = ['orange','green','purple','ocean','rose','midnight'];
function validImage(v) {
  if (!v) return '';
  const str = String(v);
  if (/^https:\/\/[^\s]{4,500}$/.test(str)) return str;
  if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(str) && str.length <= 900000) return str;
  return null;
}
function analytics() {
  const now = Date.now(), day = 86400000;
  const valid = db.orders.filter(o => o.status !== 'CANCELLED');
  const completed = db.orders.filter(o => o.status === 'COMPLETED');
  const inPeriod = (o, ms) => now - new Date(o.createdAt).getTime() <= ms;
  const sum = list => list.reduce((a, o) => a + o.total, 0);
  const period = ms => {
    const booked = valid.filter(o => inPeriod(o, ms));
    const done = completed.filter(o => inPeriod(o, ms));
    return { bookedRevenue: sum(booked), collectedIncome: sum(done), orders: booked.length,
      completed: done.length, avgOrderValue: booked.length ? Math.round(sum(booked) / booked.length) : 0 };
  };
  const payments = {};
  for (const o of valid) {
    payments[o.payment] = payments[o.payment] || { method: o.payment, orders: 0, revenue: 0 };
    payments[o.payment].orders++; payments[o.payment].revenue += o.total;
  }
  const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, orders: 0, revenue: 0 }));
  const todayStr = new Date().toDateString();
  for (const o of valid) if (new Date(o.createdAt).toDateString() === todayStr) {
    const h = new Date(o.createdAt).getHours();
    hourly[h].orders++; hourly[h].revenue += o.total;
  }
  const last7Days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(now - (6 - i) * day);
    const list = valid.filter(o => new Date(o.createdAt).toDateString() === d.toDateString());
    return { date: d.toISOString().slice(0, 10),
      label: d.toLocaleDateString('en-IN', { weekday: 'short' }),
      orders: list.length, revenue: sum(list) };
  });
  const catOf = id => (db.menu.find(m => m.id === id) || {}).category || 'Other';
  const catRev = {}, itemAgg = {};
  for (const o of valid) for (const l of o.items) {
    const c = catOf(l.id);
    catRev[c] = (catRev[c] || 0) + l.price * l.qty;
    itemAgg[l.name] = itemAgg[l.name] || { name: l.name, qty: 0, revenue: 0 };
    itemAgg[l.name].qty += l.qty; itemAgg[l.name].revenue += l.price * l.qty;
  }
  const prices = db.menu.map(m => m.price);
  const catPrices = {};
  for (const m of db.menu) { (catPrices[m.category] = catPrices[m.category] || []).push(m.price); }
  const peak = hourly.reduce((a, b) => b.orders > a.orders ? b : a, hourly[0]);
  const prep = completed.map(o => (new Date(o.updatedAt) - new Date(o.createdAt)) / 60000).filter(x => x > 0 && x < 180);
  return {
    income: { today: period(day), week: period(7 * day), month: period(30 * day), allTime: period(Infinity) },
    payments: Object.values(payments).sort((a, b) => b.revenue - a.revenue),
    hourly, last7Days,
    categoryRevenue: Object.entries(catRev).map(([category, revenue]) => ({ category, revenue })).sort((a, b) => b.revenue - a.revenue),
    topItems: Object.values(itemAgg).sort((a, b) => b.revenue - a.revenue).slice(0, 8),
    rates: {
      avgMenuPrice: prices.length ? Math.round(prices.reduce((a, b) => a + b, 0) / prices.length) : 0,
      minPrice: prices.length ? Math.min(...prices) : 0,
      maxPrice: prices.length ? Math.max(...prices) : 0,
      avgRating: db.menu.length ? +(db.menu.reduce((a, m) => a + (m.rating || 0), 0) / db.menu.length).toFixed(2) : 0,
      categoryAvgPrice: Object.entries(catPrices).map(([category, ps]) =>
        ({ category, avgPrice: Math.round(ps.reduce((a, b) => a + b, 0) / ps.length), items: ps.length })),
      topRated: [...db.menu].sort((a, b) => b.rating - a.rating).slice(0, 5)
        .map(m => ({ name: m.name, rating: m.rating, price: m.price })),
      completionRate: db.orders.length ? Math.round(completed.length / db.orders.length * 100) : 0,
      cancellationRate: db.orders.length ? Math.round(db.orders.filter(o => o.status === 'CANCELLED').length / db.orders.length * 100) : 0,
      avgPrepMins: prep.length ? Math.round(prep.reduce((a, b) => a + b, 0) / prep.length) : 0,
      peakHour: peak.orders ? peak.hour : null
    }
  };
}

async function handleApi(req, res, url) {
  const p = url.pathname;

  if (p === '/api/health') return sendJson(res, 200, { ok: true, app: 'CanteenLive', version: VERSION, uptimeSec: Math.round((Date.now() - startedAt) / 1000), time: new Date().toISOString() });

  if (p === '/api/config' && req.method === 'GET')
    return sendJson(res, 200, { setupComplete: !!config.setupComplete, canteenName: config.canteenName, tagline: config.tagline, theme: config.theme || 'orange', publicUrl: config.publicUrl || '', version: VERSION });

  if (p === '/api/connect-info' && req.method === 'GET') {
    const port = server.address() && server.address().port ? server.address().port : PORT;
    const lan = [];
    for (const ifaces of Object.values(os.networkInterfaces()))
      for (const i of ifaces || [])
        if (i.family === 'IPv4' && !i.internal) lan.push(`http://${i.address}:${port}`);
    const host = req.headers.host || `localhost:${port}`;
    const proto = req.headers['x-forwarded-proto'] || 'http';
    return sendJson(res, 200, {
      canteenName: config.canteenName,
      publicUrl: config.publicUrl || '',
      currentUrl: `${proto}://${host}`,
      lanUrls: [...new Set(lan)],
      note: config.publicUrl
        ? 'QR uses the public URL: students can connect from anywhere, no same Wi-Fi needed.'
        : 'QR uses the local network address: phone must be on the same Wi-Fi as this server. Set a Public URL in Canteen Settings (after deploying online) for anywhere access.'
    });
  }

  if (p === '/api/setup' && req.method === 'POST') {
    if (config.setupComplete) return sendJson(res, 409, { error: 'Setup is already complete.' });
    if (!rateLimit('setup:' + (req.socket.remoteAddress || ''), 10, 10 * 60000))
      return sendJson(res, 429, { error: 'Too many setup attempts.' });
    const body = await readBody(req);
    const canteenName = clean(body.canteenName, 60);
    const pin = String(body.pin || '');
    if (canteenName.length < 2) return sendJson(res, 400, { error: 'Enter your canteen name.' });
    if (!STAFF_PIN && (pin.length < 6 || pin.length > 32 || WEAK_PINS.includes(pin.toLowerCase())))
      return sendJson(res, 400, { error: 'Staff PIN must be 6-32 characters and not a common PIN like 123456.' });
    config.canteenName = canteenName;
    if (!STAFF_PIN) config.staffPinHash = hashPin(pin);
    config.setupComplete = true;
    config.setupAt = new Date().toISOString();
    saveConfig();
    if (body.includeDefaultMenu && db.menu.length === 0) { db.menu = defaultMenu(); saveDb(db); }
    log('info', 'setup_completed', { canteenName });
    broadcast('menu_updated', { stats: stats() });
    return sendJson(res, 201, { ok: true, canteenName });
  }

  if (!config.setupComplete && p !== '/api/health')
    return sendJson(res, 409, { error: 'First-run setup is required.', setupRequired: true });

  if (p === '/api/staff/login' && req.method === 'POST') {
    if (!rateLimit('login:' + (req.socket.remoteAddress || ''), 10, 5 * 60000))
      return sendJson(res, 429, { error: 'Too many login attempts. Try again in a few minutes.' });
    const body = await readBody(req);
    if (!verifyStaffPin(body.pin)) return sendJson(res, 401, { error: 'Wrong staff PIN.' });
    const secure = (IS_PROD || req.headers['x-forwarded-proto'] === 'https') ? '; Secure' : '';
    res.setHeader('Set-Cookie', `cl_staff=${signToken('staff')}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secure}`);
    log('info', 'staff_login');
    return sendJson(res, 200, { ok: true, role: 'staff' });
  }
  if (p === '/api/staff/logout' && req.method === 'POST') {
    res.setHeader('Set-Cookie', 'cl_staff=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/menu' && req.method === 'GET') {
    if (!menuCache) menuCache = JSON.stringify(db.menu);
    const etag = '"' + crypto.createHash('sha1').update(menuCache).digest('hex') + '"';
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=5');
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
    const limit = parseInt(url.searchParams.get('limit'), 10);
    const offset = Math.max(0, parseInt(url.searchParams.get('offset'), 10) || 0);
    if (limit > 0) return sendJson(res, 200, {
      menu: db.menu.slice(offset, offset + limit),
      pagination: { total: db.menu.length, limit, offset, hasMore: offset + limit < db.menu.length }
    });
    return sendJson(res, 200, { menu: db.menu });
  }
  if (p === '/api/stats' && req.method === 'GET') return sendJson(res, 200, { stats: stats() });

  if (p === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ stats: stats() })}\n\n`);
    sseClients.add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
    req.on('close', () => { clearInterval(ping); sseClients.delete(res); });
    return;
  }

  if (p === '/api/orders' && req.method === 'GET') {
    const phone = clean(url.searchParams.get('phone'), 20);
    if (!phone) return sendJson(res, 400, { error: 'phone is required' });
    const orders = db.orders.filter(o => o.phone === phone)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return sendJson(res, 200, { orders });
  }

  if (p === '/api/orders' && req.method === 'POST') {
    if (!rateLimit('order:' + (req.socket.remoteAddress || ''), 30, 60000))
      return sendJson(res, 429, { error: 'Too many orders too fast. Please wait a minute.' });
    const body = await readBody(req);
    /* Idempotency: double-tap / retry with same key returns the same order */
    const idemKey = clean(req.headers['idempotency-key'] || body.idempotencyKey, 80);
    db.idempotency = db.idempotency || {};
    if (idemKey && db.idempotency[idemKey]) {
      const existing = db.orders.find(o => o.id === db.idempotency[idemKey]);
      if (existing) return sendJson(res, 200, { order: existing, duplicate: true });
    }
    const customerName = clean(body.customerName, 60);
    const phone = clean(body.phone, 20).replace(/[^\d+]/g, '');
    const payment = ['UPI', 'Cash', 'Card'].includes(body.payment) ? body.payment : 'UPI';
    const pickup = ['ASAP', 'In 15 min', 'In 30 min'].includes(body.pickup) ? body.pickup : 'ASAP';
    const note = clean(body.note, 160);
    if (customerName.length < 2) return sendJson(res, 400, { error: 'Please enter your name.' });
    if (phone.replace(/\D/g, '').length < 10) return sendJson(res, 400, { error: 'Please enter a valid 10-digit mobile number.' });
    if (!Array.isArray(body.items) || !body.items.length) return sendJson(res, 400, { error: 'Your cart is empty.' });

    const merged = {};
    for (const it of body.items) merged[it.id] = (merged[it.id] || 0) + (parseInt(it.qty, 10) || 0);
    const lines = [];
    for (const it of Object.entries(merged).map(([id, qty]) => ({ id, qty }))) {
      const item = db.menu.find(m => m.id === it.id);
      const qty = Math.max(1, Math.min(20, parseInt(it.qty, 10) || 0));
      if (!item) return sendJson(res, 400, { error: 'One item in your cart is no longer on the menu.' });
      if (!item.available || item.stock < qty)
        return sendJson(res, 409, { error: `${item.name} has only ${Math.max(0, item.stock)} left. Please reduce quantity.` });
      lines.push({ id: item.id, name: item.name, emoji: item.emoji, price: item.price, qty, prepMins: item.prepMins });
    }
    for (const l of lines) db.menu.find(m => m.id === l.id).stock -= l.qty;

    const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
    const gst = Math.round(subtotal * 0.05);
    db.tokenSeq = (db.tokenSeq || 100) + 1;
    const order = {
      id: 'ord_' + crypto.randomBytes(6).toString('hex'),
      token: 'C-' + db.tokenSeq,
      pickupCode: String(crypto.randomInt(1000, 10000)),
      customerName, phone, payment, note, pickup,
      items: lines, subtotal, gst, total: subtotal + gst,
      status: 'PLACED', etaMins: 10,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      history: [{ status: 'PLACED', at: new Date().toISOString() }]
    };
    order.etaMins = etaFor(order);
    db.orders.push(order);
    if (idemKey) db.idempotency[idemKey] = order.id;
    saveDb(db);
    broadcast('order_created', { orderId: order.id, token: order.token, stats: stats() });
    broadcast('menu_updated', { stats: stats() });
    return sendJson(res, 201, { order });
  }

  const cancelMatch = p.match(/^\/api\/orders\/([\w-]+)\/cancel$/);
  if (cancelMatch && req.method === 'POST') {
    const body = await readBody(req);
    const order = db.orders.find(o => o.id === cancelMatch[1]);
    if (!order) return sendJson(res, 404, { error: 'Order not found.' });
    if (!isStaff(req) && clean(body.phone, 20) !== order.phone)
      return sendJson(res, 403, { error: 'You can cancel only your own order.' });
    if (!['PLACED', 'ACCEPTED'].includes(order.status) && !isStaff(req))
      return sendJson(res, 409, { error: 'This order is already being prepared and cannot be cancelled.' });
    if (['COMPLETED', 'CANCELLED'].includes(order.status))
      return sendJson(res, 409, { error: 'This order is already closed.' });
    order.status = 'CANCELLED';
    order.updatedAt = new Date().toISOString();
    order.history.push({ status: 'CANCELLED', at: order.updatedAt });
    for (const l of order.items) {
      const m = db.menu.find(x => x.id === l.id);
      if (m) m.stock += l.qty;
    }
    saveDb(db);
    broadcast('order_updated', { orderId: order.id, token: order.token, status: order.status, stats: stats() });
    broadcast('menu_updated', { stats: stats() });
    return sendJson(res, 200, { order });
  }

  /* ---------- Staff ---------- */
  if (p.startsWith('/api/staff/')) {
    if (!isStaff(req)) return sendJson(res, 401, { error: 'Wrong staff PIN.' });

    if (p === '/api/staff/orders' && req.method === 'GET') {
      let orders = [...db.orders].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      const limit = parseInt(url.searchParams.get('limit'), 10);
      const offset = Math.max(0, parseInt(url.searchParams.get('offset'), 10) || 0);
      const total = orders.length;
      if (limit > 0) orders = orders.slice(offset, offset + limit);
      return sendJson(res, 200, { orders, stats: stats(), pagination: { total, limit: limit || total, offset } });
    }

    if (p === '/api/staff/change-pin' && req.method === 'POST') {
      if (STAFF_PIN) return sendJson(res, 400, { error: 'Staff PIN is managed by the STAFF_PIN environment variable.' });
      const body = await readBody(req);
      if (!verifyStaffPin(body.currentPin)) return sendJson(res, 401, { error: 'Current PIN is wrong.' });
      const pin = String(body.newPin || '');
      if (pin.length < 6 || pin.length > 32 || WEAK_PINS.includes(pin.toLowerCase()))
        return sendJson(res, 400, { error: 'New PIN must be 6-32 characters and not a common PIN.' });
      config.staffPinHash = hashPin(pin); saveConfig();
      log('info', 'staff_pin_changed');
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/staff/settings' && req.method === 'PATCH') {
      const body = await readBody(req);
      if (body.canteenName !== undefined) {
        const name = clean(body.canteenName, 60);
        if (name.length < 2) return sendJson(res, 400, { error: 'Canteen name is too short.' });
        config.canteenName = name;
      }
      if (body.tagline !== undefined) config.tagline = clean(body.tagline, 90);
      if (body.publicUrl !== undefined) {
        const u = clean(body.publicUrl, 300).replace(/\/$/, '');
        if (u && !/^https?:\/\/[^\s]+$/.test(u)) return sendJson(res, 400, { error: 'Public URL must start with http:// or https://' });
        config.publicUrl = u;
      }
      if (body.theme !== undefined) {
        if (!THEMES.includes(body.theme)) return sendJson(res, 400, { error: 'Invalid theme.' });
        config.theme = body.theme;
      }
      saveConfig();
      log('info', 'settings_updated', { canteenName: config.canteenName, theme: config.theme });
      broadcast('settings_updated', { canteenName: config.canteenName, tagline: config.tagline, theme: config.theme });
      return sendJson(res, 200, { ok: true, canteenName: config.canteenName, tagline: config.tagline, theme: config.theme, publicUrl: config.publicUrl || '' });
    }
    if (p === '/api/staff/analytics' && req.method === 'GET')
      return sendJson(res, 200, { analytics: analytics() });
    if (p === '/api/staff/metrics' && req.method === 'GET') {
      let backups = 0;
      try { backups = fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.json')).length; } catch (_) {}
      return sendJson(res, 200, { metrics: {
        version: VERSION, uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        requests: requestCount, errors: errorCount, sseClients: sseClients.size,
        latencyMs: { p50: percentile(latencies, 50), p95: percentile(latencies, 95), p99: percentile(latencies, 99) },
        backups, lastBackupAt: lastBackupAt ? new Date(lastBackupAt).toISOString() : null,
        queuedJobs: jobQueue.length
      }});
    }
    if (p === '/api/staff/backup' && req.method === 'POST') {
      const file = backupDb('manual');
      return sendJson(res, file ? 200 : 500, file ? { ok: true, file: path.basename(file) } : { error: 'Backup failed' });
    }

    const statusMatch = p.match(/^\/api\/staff\/orders\/([\w-]+)\/status$/);
    if (statusMatch && req.method === 'PATCH') {
      const body = await readBody(req);
      const order = db.orders.find(o => o.id === statusMatch[1]);
      if (!order) return sendJson(res, 404, { error: 'Order not found.' });
      if (!STATUSES.includes(body.status)) return sendJson(res, 400, { error: 'Invalid status.' });
      order.status = body.status;
      order.updatedAt = new Date().toISOString();
      order.history.push({ status: body.status, at: order.updatedAt });
      saveDb(db);
      log('info', 'order_status_changed', { token: order.token, status: order.status });
      broadcast('order_updated', { orderId: order.id, token: order.token, status: order.status, stats: stats() });
      return sendJson(res, 200, { order, stats: stats() });
    }

    if (p === '/api/staff/menu' && req.method === 'POST') {
      const body = await readBody(req);
      const name = clean(body.name, 70);
      const price = Math.max(1, Math.min(5000, Number(body.price) || 0));
      if (!name || !price) return sendJson(res, 400, { error: 'Item name and price are required.' });
      if (body.image && validImage(body.image) === null)
        return sendJson(res, 400, { error: 'Image must be an https URL or uploaded JPG/PNG/WebP under ~650KB.' });
      const item = {
        id: 'm_' + crypto.randomBytes(4).toString('hex'),
        name,
        emoji: clean(body.emoji, 4) || '🍽️',
        category: clean(body.category, 40) || 'Snacks',
        price,
        prepMins: Math.max(1, Math.min(60, Number(body.prepMins) || 8)),
        stock: Math.max(0, Math.min(999, Number(body.stock) || 20)),
        veg: body.veg !== false,
        rating: 4.5,
        desc: clean(body.desc, 160) || 'Freshly prepared in the canteen',
        image: validImage(body.image) || '',
        available: true
      };
      db.menu.unshift(item);
      saveDb(db);
      broadcast('menu_updated', { stats: stats() });
      return sendJson(res, 201, { item });
    }

    const menuMatch = p.match(/^\/api\/staff\/menu\/([\w-]+)$/);
    if (menuMatch && req.method === 'PATCH') {
      const body = await readBody(req);
      const item = db.menu.find(m => m.id === menuMatch[1]);
      if (!item) return sendJson(res, 404, { error: 'Menu item not found.' });
      if (body.price !== undefined) item.price = Math.max(1, Math.min(5000, Number(body.price) || item.price));
      if (body.stock !== undefined) item.stock = Math.max(0, Math.min(999, Number(body.stock) || 0));
      if (body.available !== undefined) item.available = !!body.available;
      if (body.name !== undefined) item.name = clean(body.name, 70) || item.name;
      if (body.emoji !== undefined) item.emoji = clean(body.emoji, 4) || item.emoji;
      if (body.category !== undefined) item.category = clean(body.category, 40) || item.category;
      if (body.desc !== undefined) item.desc = clean(body.desc, 160);
      if (body.veg !== undefined) item.veg = !!body.veg;
      if (body.prepMins !== undefined) item.prepMins = Math.max(1, Math.min(60, Number(body.prepMins) || item.prepMins));
      if (body.rating !== undefined) item.rating = Math.max(0, Math.min(5, Number(body.rating) || item.rating));
      if (body.image !== undefined) {
        const img = validImage(body.image);
        if (img === null) return sendJson(res, 400, { error: 'Image must be an https URL or uploaded JPG/PNG/WebP under ~650KB.' });
        item.image = img;
      }
      saveDb(db);
      broadcast('menu_updated', { stats: stats() });
      return sendJson(res, 200, { item });
    }
    if (menuMatch && req.method === 'DELETE') {
      const before = db.menu.length;
      db.menu = db.menu.filter(m => m.id !== menuMatch[1]);
      if (db.menu.length === before) return sendJson(res, 404, { error: 'Menu item not found.' });
      saveDb(db);
      broadcast('menu_updated', { stats: stats() });
      return sendJson(res, 200, { ok: true });
    }

  }

  return sendJson(res, 404, { error: 'API route not found.' });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'
};

function serveStatic(req, res, url) {
  let filePath = url.pathname === '/' ? '/index.html' : url.pathname;
  filePath = path.normalize(path.join(PUBLIC_DIR, filePath));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA fallback
      return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(html);
      });
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': filePath.endsWith('.html') ? 'no-cache' : 'public, max-age=3600'
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const reqId = crypto.randomBytes(4).toString('hex');
  const t0 = Date.now();
  requestCount++;

  /* Security headers on every response */
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'");
  res.setHeader('X-Request-Id', reqId);
  const allowedOrigin = process.env.FRONTEND_ORIGIN || '';
  if (allowedOrigin && req.headers.origin === allowedOrigin) {
    res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Staff-Pin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS' && url.pathname.startsWith('/api/')) {
    res.writeHead(204); return res.end();
  }
  if (req.headers['x-forwarded-proto'] === 'https')
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');

  /* Brotli / gzip compression for text responses (not SSE).
     writeHead is deferred until first write/end so we can still
     add Content-Encoding after seeing the body. */
  let pendingStatus = null;
  const origWriteHead = res.writeHead.bind(res);
  const flushHead = () => {
    if (pendingStatus !== null) { const c = pendingStatus; pendingStatus = null; origWriteHead(c); }
  };
  res.writeHead = (code, headers) => {
    pendingStatus = code; res.statusCode = code;
    if (headers && typeof headers === 'object')
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    return res;
  };
  const origWrite = res.write.bind(res);
  res.write = (...args) => { flushHead(); return origWrite(...args); };
  const origEnd = res.end.bind(res);
  res.end = (data, ...rest) => {
    const type = String(res.getHeader('Content-Type') || '');
    const accept = String(req.headers['accept-encoding'] || '');
    if (data && data.length > 1024 && /json|text|javascript|css/.test(type) && !type.includes('event-stream')) {
      try {
        if (accept.includes('br')) {
          res.setHeader('Content-Encoding', 'br'); flushHead();
          return origEnd(zlib.brotliCompressSync(data), ...rest);
        }
        if (accept.includes('gzip')) {
          res.setHeader('Content-Encoding', 'gzip'); flushHead();
          return origEnd(zlib.gzipSync(data), ...rest);
        }
      } catch (_) {}
    }
    flushHead();
    return origEnd(data, ...rest);
  };

  res.on('finish', () => {
    const ms = Date.now() - t0;
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/events') {
      latencies.push(ms); if (latencies.length > 500) latencies.shift();
      if (res.statusCode >= 500) errorCount++;
      log('info', 'request', { reqId, method: req.method, path: url.pathname, status: res.statusCode, ms });
    }
  });

  try {
    if (url.pathname.startsWith('/api/')) {
      if (!rateLimit('api:' + (req.socket.remoteAddress || ''), 600, 60000))
        return sendJson(res, 429, { error: 'Rate limit exceeded. Slow down a little.' });
      await handleApi(req, res, url);
    } else serveStatic(req, res, url);
  } catch (err) {
    errorCount++;
    log('error', 'unhandled', { reqId, error: err.message });
    if (!res.headersSent) sendJson(res, 500, { error: err.message || 'Server error' });
  }
});
server.requestTimeout = 30000;
server.headersTimeout = 15000;
server.keepAliveTimeout = 5000;

/* Automated backups: on boot + every 15 minutes (via job queue) */
enqueueJob('backup-boot', () => backupDb('boot'));
setInterval(() => enqueueJob('backup-interval', () => backupDb('interval')), 15 * 60000).unref();

process.on('SIGTERM', () => { log('info', 'shutdown'); server.close(() => process.exit(0)); });
process.on('SIGINT', () => { log('info', 'shutdown'); server.close(() => process.exit(0)); });

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log('');
    console.log('  🍽️  CanteenLive is running');
    console.log(`  Student + Staff app : http://localhost:${PORT}`);
    console.log(config.setupComplete ? `  Canteen             : ${config.canteenName}` : '  First run           : open the site to complete setup (set staff PIN)');
    console.log('  Same Wi-Fi phones   : use http://<your-laptop-IP>:' + PORT);
    console.log('');
  });
}

module.exports = { server };
