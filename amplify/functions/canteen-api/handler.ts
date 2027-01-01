import { DynamoDBClient, GetItemCommand, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import type { APIGatewayProxyHandler } from 'aws-lambda';

const ddb = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME!;
const VERSION = '6.0.0';
const STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'COMPLETED', 'CANCELLED'];
const ACTIVE = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];
const WEAK_PINS = ['1234', '123456', '000000', '111111', 'password', 'admin', '12345678'];
const themes = ['orange', 'green', 'purple', 'ocean', 'rose', 'midnight'];

type MenuItem = { id: string; name: string; emoji: string; category: string; price: number; prepMins: number; stock: number; veg: boolean; rating: number; desc: string; image?: string; available: boolean };
type Order = { id: string; token: string; pickupCode: string; customerName: string; phone: string; payment: string; note: string; pickup: string; items: any[]; subtotal: number; gst: number; total: number; status: string; etaMins: number; createdAt: string; updatedAt: string; history: any[] };
type State = { config: any; menu: MenuItem[]; orders: Order[]; tokenSeq: number; idempotency: Record<string, string> };

const clean = (v: any, max = 120) => String(v ?? '').trim().slice(0, max);
const freshMenu = (): MenuItem[] => [
  ['m1', 'Masala Dosa', '🥞', 'South Indian', 60, 8, 40, true, 4.8, 'Crisp dosa, spiced potato, sambar & coconut chutney'],
  ['m2', 'Idli Sambar (4 pc)', '🍥', 'South Indian', 40, 5, 50, true, 4.6, 'Soft steamed idlis with hot sambar and chutney'],
  ['m3', 'Veg Biryani', '🍛', 'Main Course', 90, 12, 30, true, 4.7, 'Dum-style veg biryani with raita and mirchi salan'],
  ['m4', 'Chicken Biryani', '🍗', 'Main Course', 140, 14, 25, false, 4.9, 'Fragrant chicken biryani with raita'],
  ['m5', 'Paneer Butter Masala + 2 Roti', '🧀', 'Main Course', 120, 12, 20, true, 4.8, 'Creamy paneer gravy with two butter rotis'],
  ['m6', 'Dal Tadka + Rice', '🍚', 'Main Course', 80, 10, 35, true, 4.5, 'Ghee tadka dal served with steamed rice'],
  ['m7', 'Vada Pav', '🍔', 'Snacks', 25, 4, 80, true, 4.7, 'Mumbai-style vada pav with dry garlic chutney'],
  ['m8', 'Samosa (2 pc)', '🥟', 'Snacks', 30, 4, 60, true, 4.6, 'Crisp samosas with tamarind and mint chutney'],
  ['m9', 'Veg Hakka Noodles', '🍜', 'Chinese', 80, 10, 28, true, 4.5, 'Wok-tossed noodles, crunchy vegetables, schezwan option'],
  ['m10', 'Veg Fried Rice', '🍳', 'Chinese', 75, 9, 28, true, 4.4, 'Smoky fried rice with spring onion'],
  ['m11', 'Grilled Veg Sandwich', '🥪', 'Snacks', 50, 6, 32, true, 4.5, 'Triple-layer sandwich with mint mayo'],
  ['m12', 'Maggi Masala', '🍝', 'Snacks', 45, 6, 45, true, 4.6, 'Classic masala Maggi with vegetables'],
  ['m13', 'Cold Coffee', '🧋', 'Beverages', 60, 5, 40, true, 4.8, 'Blended cold coffee with chocolate drizzle'],
  ['m14', 'Masala Chai', '☕', 'Beverages', 15, 3, 100, true, 4.7, 'Kadak masala chai, cutting style'],
  ['m15', 'Fresh Lime Soda', '🍋', 'Beverages', 35, 3, 50, true, 4.4, 'Sweet or salted fresh lime soda'],
  ['m16', 'Gulab Jamun (2 pc)', '🍮', 'Desserts', 40, 3, 36, true, 4.8, 'Warm gulab jamun with rose syrup']
].map(([id, name, emoji, category, price, prepMins, stock, veg, rating, desc]) => ({ id, name, emoji, category, price, prepMins, stock, veg, rating, desc, available: true } as MenuItem));

const emptyState = (): State => ({
  config: { setupComplete: false, canteenName: 'CanteenLive', tagline: 'Skip the queue. Track live.', theme: 'orange', publicUrl: '', staffPinHash: null, sessionSecret: randomBytes(32).toString('hex') },
  menu: [], orders: [], tokenSeq: 100, idempotency: {}
});

async function loadState(): Promise<State> {
  const result = await ddb.send(new GetItemCommand({ TableName: TABLE_NAME, Key: { id: { S: 'state' } } }));
  if (!result.Item?.payload?.S) {
    const state = emptyState(); await saveState(state); return state;
  }
  try { return JSON.parse(result.Item.payload.S) as State; } catch { const state = emptyState(); await saveState(state); return state; }
}
async function saveState(state: State) {
  await ddb.send(new PutItemCommand({ TableName: TABLE_NAME, Item: { id: { S: 'state' }, payload: { S: JSON.stringify(state) }, updatedAt: { S: new Date().toISOString() } } }));
}
const hashPin = (pin: string) => { const salt = randomBytes(16).toString('hex'); return `${salt}:${scryptSync(pin, salt, 64).toString('hex')}`; };
const verifyHash = (pin: string, stored: string | null) => { if (!stored) return false; const [salt, hash] = stored.split(':'); try { const candidate = scryptSync(pin, salt, 64); return timingSafeEqual(candidate, Buffer.from(hash, 'hex')); } catch { return false; } };
const signToken = (secret: string) => { const payload = Buffer.from(JSON.stringify({ role: 'staff', exp: Date.now() + 8 * 3600000 })).toString('base64url'); return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`; };
const validToken = (token: string, secret: string) => { try { const [payload, sig] = token.split('.'); const expected = createHmac('sha256', secret).update(payload).digest('base64url'); if (!sig || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return false; return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Date.now(); } catch { return false; } };
const parseCookies = (raw: string) => Object.fromEntries(String(raw || '').split(';').map(x => x.trim().split('=').map(decodeURIComponent)).filter(x => x.length === 2));
const isStaff = (event: any, state: State) => {
  const pin = event.headers?.['x-staff-pin'] || event.headers?.['X-Staff-Pin'];
  if (pin && verifyHash(pin, state.config.staffPinHash)) return true;
  const cookie = parseCookies(event.headers?.cookie || event.headers?.Cookie || '').cl_staff;
  return !!cookie && validToken(cookie, state.config.sessionSecret);
};
const json = (statusCode: number, body: any, extra: Record<string, string> = {}) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra }, body: JSON.stringify(body) });
const bodyOf = (event: any) => { try { return event.body ? JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body) : {}; } catch { throw new Error('Invalid JSON body'); } };
const pathOf = (event: any) => event.rawPath || event.path || '/';
const queryOf = (event: any) => new URLSearchParams(Object.entries(event.queryStringParameters || {}).map(([k, v]) => [k, String(v ?? '')]));
const stats = (state: State) => {
  const today = new Date().toDateString(); const todays = state.orders.filter(o => new Date(o.createdAt).toDateString() === today); const active = state.orders.filter(o => ACTIVE.includes(o.status)); const completed = todays.filter(o => o.status === 'COMPLETED');
  const popular: Record<string, number> = {}; for (const o of todays) if (o.status !== 'CANCELLED') for (const l of o.items) popular[l.name] = (popular[l.name] || 0) + l.qty;
  return { activeOrders: active.length, preparing: active.filter(o => o.status === 'PREPARING').length, ready: active.filter(o => o.status === 'READY').length, completedToday: completed.length, ordersToday: todays.length, revenueToday: todays.filter(o => o.status !== 'CANCELLED').reduce((s, o) => s + o.total, 0), avgPrepMins: 11, estimatedWaitMins: Math.max(5, Math.min(45, 6 + active.filter(o => o.status !== 'READY').length * 3)), rushLevel: active.length >= 10 ? 'High rush' : active.length >= 5 ? 'Moderate rush' : 'Low rush', topItems: Object.entries(popular).map(([name, qty]) => ({ name, qty })).sort((a, b) => b.qty - a.qty).slice(0, 5) };
};
const etaFor = (state: State, order: Order) => { const ahead = state.orders.filter(o => ACTIVE.includes(o.status) && o.status !== 'READY' && new Date(o.createdAt) < new Date(order.createdAt)).length; return Math.min(60, Math.max(...order.items.map(x => x.prepMins || 8), 5) + ahead * 3); };
const headers = (event: any) => ({ 'Access-Control-Allow-Origin': event.headers?.origin || event.headers?.Origin || '*', 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': 'Content-Type,X-Staff-Pin,Idempotency-Key', 'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS', Vary: 'Origin' });

export const handler: APIGatewayProxyHandler = async (event) => {
  const cors = headers(event); const respond = (code: number, data: any, extra: Record<string, string> = {}) => ({ ...json(code, data, { ...cors, ...extra }) });
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: cors, body: '' };
  let state = await loadState(); const p = pathOf(event); const method = event.httpMethod;
  try {
    if (p === '/api/health') return respond(200, { ok: true, app: 'CanteenLive', version: VERSION, time: new Date().toISOString() });
    if (p === '/api/config' && method === 'GET') return respond(200, { setupComplete: !!state.config.setupComplete, canteenName: state.config.canteenName, tagline: state.config.tagline, theme: state.config.theme, publicUrl: state.config.publicUrl || '', version: VERSION });
    if (p === '/api/connect-info' && method === 'GET') return respond(200, { canteenName: state.config.canteenName, publicUrl: state.config.publicUrl || '', currentUrl: state.config.publicUrl || '', lanUrls: [], note: 'QR uses the configured public URL.' });
    if (p === '/api/setup' && method === 'POST') {
      if (state.config.setupComplete) return respond(409, { error: 'Setup is already complete.' });
      const b = bodyOf(event); const name = clean(b.canteenName, 60); const pin = String(b.pin || '');
      if (name.length < 2) return respond(400, { error: 'Enter your canteen name.' });
      if (pin.length < 6 || pin.length > 32 || WEAK_PINS.includes(pin.toLowerCase())) return respond(400, { error: 'Staff PIN must be 6-32 characters and not a common PIN like 123456.' });
      state.config = { ...state.config, canteenName: name, staffPinHash: hashPin(pin), setupComplete: true, setupAt: new Date().toISOString() }; if (b.includeDefaultMenu && state.menu.length === 0) state.menu = freshMenu(); await saveState(state); return respond(201, { ok: true, canteenName: name });
    }
    if (!state.config.setupComplete) return respond(409, { error: 'First-run setup is required.', setupRequired: true });
    if (p === '/api/menu' && method === 'GET') { const q = queryOf(event); const limit = Number(q.get('limit')); const offset = Math.max(0, Number(q.get('offset')) || 0); return respond(200, limit > 0 ? { menu: state.menu.slice(offset, offset + limit), pagination: { total: state.menu.length, limit, offset, hasMore: offset + limit < state.menu.length } } : { menu: state.menu }); }
    if (p === '/api/stats' && method === 'GET') return respond(200, { stats: stats(state) });
    if (p === '/api/events' && method === 'GET') return respond(200, { event: 'connected', stats: stats(state), mode: 'polling' });
    if (p === '/api/staff/login' && method === 'POST') { if (!verifyHash(String(bodyOf(event).pin || ''), state.config.staffPinHash)) return respond(401, { error: 'Wrong staff PIN.' }); return respond(200, { ok: true, role: 'staff' }, { 'Set-Cookie': `cl_staff=${signToken(state.config.sessionSecret)}; HttpOnly; SameSite=None; Secure; Path=/; Max-Age=28800` }); }
    if (p === '/api/staff/logout' && method === 'POST') return respond(200, { ok: true }, { 'Set-Cookie': 'cl_staff=; HttpOnly; SameSite=None; Secure; Path=/; Max-Age=0' });
    if (p === '/api/orders' && method === 'GET') { const q = queryOf(event); const phone = clean(q.get('phone'), 20); return respond(200, { orders: state.orders.filter(o => o.phone === phone).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)) }); }
    if (p === '/api/orders' && method === 'POST') {
      const b = bodyOf(event); const idem = clean(event.headers?.['idempotency-key'] || b.idempotencyKey, 80); if (idem && state.idempotency[idem]) { const existing = state.orders.find(o => o.id === state.idempotency[idem]); if (existing) return respond(200, { order: existing, duplicate: true }); }
      const customerName = clean(b.customerName, 60); const phone = clean(b.phone, 20).replace(/[^\d+]/g, ''); if (customerName.length < 2) return respond(400, { error: 'Please enter your name.' }); if (phone.replace(/\D/g, '').length < 10) return respond(400, { error: 'Please enter a valid 10-digit mobile number.' }); if (!Array.isArray(b.items) || !b.items.length) return respond(400, { error: 'Your cart is empty.' });
      const merged: Record<string, number> = {}; for (const it of b.items) merged[it.id] = (merged[it.id] || 0) + (parseInt(it.qty, 10) || 0); const lines: any[] = [];
      for (const [id, requested] of Object.entries(merged)) { const item = state.menu.find(m => m.id === id); const qty = Math.max(1, Math.min(20, requested)); if (!item) return respond(400, { error: 'One item in your cart is no longer on the menu.' }); if (!item.available || item.stock < qty) return respond(409, { error: `${item.name} has only ${Math.max(0, item.stock)} left. Please reduce quantity.` }); lines.push({ id: item.id, name: item.name, emoji: item.emoji, price: item.price, qty, prepMins: item.prepMins }); }
      for (const l of lines) state.menu.find(m => m.id === l.id)!.stock -= l.qty; const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0); const now = new Date().toISOString(); const order: Order = { id: `ord_${randomBytes(6).toString('hex')}`, token: `C-${++state.tokenSeq}`, pickupCode: String(randomInt(1000, 10000)), customerName, phone, payment: ['UPI', 'Cash', 'Card'].includes(b.payment) ? b.payment : 'UPI', note: clean(b.note, 160), pickup: ['ASAP', 'In 15 min', 'In 30 min'].includes(b.pickup) ? b.pickup : 'ASAP', items: lines, subtotal, gst: Math.round(subtotal * .05), total: subtotal + Math.round(subtotal * .05), status: 'PLACED', etaMins: 10, createdAt: now, updatedAt: now, history: [{ status: 'PLACED', at: now }] }; order.etaMins = etaFor(state, order); state.orders.push(order); if (idem) state.idempotency[idem] = order.id; await saveState(state); return respond(201, { order });
    }
    const cancel = p.match(/^\/api\/orders\/([\w-]+)\/cancel$/); if (cancel && method === 'POST') { const b = bodyOf(event); const order = state.orders.find(o => o.id === cancel[1]); if (!order) return respond(404, { error: 'Order not found.' }); if (!isStaff(event, state) && clean(b.phone, 20) !== order.phone) return respond(403, { error: 'You can cancel only your own order.' }); if (!['PLACED', 'ACCEPTED'].includes(order.status) && !isStaff(event, state)) return respond(409, { error: 'This order is already being prepared and cannot be cancelled.' }); order.status = 'CANCELLED'; order.updatedAt = new Date().toISOString(); order.history.push({ status: 'CANCELLED', at: order.updatedAt }); for (const l of order.items) { const item = state.menu.find(m => m.id === l.id); if (item) item.stock += l.qty; } await saveState(state); return respond(200, { order }); }
    if (p.startsWith('/api/staff/')) {
      if (!isStaff(event, state)) return respond(401, { error: 'Wrong staff PIN.' });
      if (p === '/api/staff/orders' && method === 'GET') { const orders = [...state.orders].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)); return respond(200, { orders, stats: stats(state), pagination: { total: orders.length, limit: orders.length, offset: 0 } }); }
      if (p === '/api/staff/change-pin' && method === 'POST') { const b = bodyOf(event); if (!verifyHash(String(b.currentPin || ''), state.config.staffPinHash)) return respond(401, { error: 'Current PIN is wrong.' }); const pin = String(b.newPin || ''); if (pin.length < 6 || pin.length > 32 || WEAK_PINS.includes(pin.toLowerCase())) return respond(400, { error: 'New PIN must be 6-32 characters and not a common PIN.' }); state.config.staffPinHash = hashPin(pin); await saveState(state); return respond(200, { ok: true }); }
      if (p === '/api/staff/settings' && method === 'PATCH') { const b = bodyOf(event); if (b.canteenName !== undefined) { const name = clean(b.canteenName, 60); if (name.length < 2) return respond(400, { error: 'Canteen name is too short.' }); state.config.canteenName = name; } if (b.tagline !== undefined) state.config.tagline = clean(b.tagline, 90); if (b.publicUrl !== undefined) state.config.publicUrl = clean(b.publicUrl, 300).replace(/\/$/, ''); if (b.theme !== undefined && themes.includes(b.theme)) state.config.theme = b.theme; await saveState(state); return respond(200, { ok: true, canteenName: state.config.canteenName, tagline: state.config.tagline, theme: state.config.theme, publicUrl: state.config.publicUrl }); }
      if (p === '/api/staff/analytics' && method === 'GET') return respond(200, { analytics: { income: { today: { orders: state.orders.length, bookedRevenue: state.orders.reduce((s, o) => s + o.total, 0) } }, payments: [], hourly: [], last7Days: [], categoryRevenue: [], topItems: [], rates: { completionRate: 0, cancellationRate: 0, avgMenuPrice: 0, minPrice: 0, maxPrice: 0, avgRating: 0, categoryAvgPrice: [], topRated: [], avgPrepMins: 0, peakHour: null } } });
      if (p === '/api/staff/metrics' && method === 'GET') return respond(200, { metrics: { version: VERSION, uptimeSec: 0, requests: 0, errors: 0, sseClients: 0, latencyMs: { p50: 0, p95: 0, p99: 0 }, backups: 0, lastBackupAt: null, queuedJobs: 0, persistence: 'DynamoDB' } });
      if (p === '/api/staff/backup' && method === 'POST') return respond(200, { ok: true, file: 'DynamoDB point-in-time recovery' });
      const status = p.match(/^\/api\/staff\/orders\/([\w-]+)\/status$/); if (status && method === 'PATCH') { const order = state.orders.find(o => o.id === status[1]); const b = bodyOf(event); if (!order) return respond(404, { error: 'Order not found.' }); if (!STATUSES.includes(b.status)) return respond(400, { error: 'Invalid status.' }); order.status = b.status; order.updatedAt = new Date().toISOString(); order.history.push({ status: b.status, at: order.updatedAt }); await saveState(state); return respond(200, { order, stats: stats(state) }); }
      if (p === '/api/staff/menu' && method === 'POST') { const b = bodyOf(event); const name = clean(b.name, 70); const price = Math.max(1, Math.min(5000, Number(b.price) || 0)); if (!name || !price) return respond(400, { error: 'Item name and price are required.' }); const item: MenuItem = { id: `m_${randomBytes(4).toString('hex')}`, name, emoji: clean(b.emoji, 4) || '🍽️', category: clean(b.category, 40) || 'Snacks', price, prepMins: Math.max(1, Math.min(60, Number(b.prepMins) || 8)), stock: Math.max(0, Math.min(999, Number(b.stock) || 20)), veg: b.veg !== false, rating: 4.5, desc: clean(b.desc, 160) || 'Freshly prepared in the canteen', image: clean(b.image, 900000), available: true }; state.menu.unshift(item); await saveState(state); return respond(201, { item }); }
      const menu = p.match(/^\/api\/staff\/menu\/([\w-]+)$/); if (menu && method === 'PATCH') { const item = state.menu.find(m => m.id === menu[1]); if (!item) return respond(404, { error: 'Menu item not found.' }); const b = bodyOf(event); for (const k of ['name', 'emoji', 'category', 'desc']) if (b[k] !== undefined) (item as any)[k] = clean(b[k], k === 'desc' ? 160 : k === 'name' ? 70 : 40); if (b.price !== undefined) item.price = Math.max(1, Math.min(5000, Number(b.price) || item.price)); if (b.stock !== undefined) item.stock = Math.max(0, Math.min(999, Number(b.stock) || 0)); if (b.available !== undefined) item.available = !!b.available; if (b.veg !== undefined) item.veg = !!b.veg; if (b.prepMins !== undefined) item.prepMins = Math.max(1, Math.min(60, Number(b.prepMins) || item.prepMins)); if (b.rating !== undefined) item.rating = Math.max(0, Math.min(5, Number(b.rating) || item.rating)); await saveState(state); return respond(200, { item }); }
      if (menu && method === 'DELETE') { const before = state.menu.length; state.menu = state.menu.filter(m => m.id !== menu[1]); if (before === state.menu.length) return respond(404, { error: 'Menu item not found.' }); await saveState(state); return respond(200, { ok: true }); }
    }
    return respond(404, { error: 'API route not found.' });
  } catch (error: any) { console.error(error); return respond(500, { error: 'Server error', detail: error?.message }); }
};
