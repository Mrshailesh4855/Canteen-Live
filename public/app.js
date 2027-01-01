'use strict';
/* CanteenLive frontend — live updates via Server-Sent Events */
const $ = id => document.getElementById(id);
const API_BASE = (window.CANTEENLIVE_API_BASE || '').replace(/\/$/, '');
const apiUrl = path => API_BASE + path;
const money = n => '₹' + Number(n || 0).toLocaleString('en-IN');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let menu = [];
let cart = JSON.parse(localStorage.getItem('cl_cart') || '{}');
let myOrders = [];
let staffOrders = [];
let stats = null;
let activeCategory = 'All';
let staffPin = sessionStorage.getItem('cl_pin') || '';
let prevMyStatus = {};
let firstMyLoad = true;

const STATUS_LABEL = {
  PLACED: '🟡 Placed', ACCEPTED: '🔵 Accepted', PREPARING: '🟠 Preparing',
  READY: '🟢 Ready for pickup', COMPLETED: '✅ Completed', CANCELLED: '❌ Cancelled'
};
const NEXT = {
  PLACED: ['ACCEPTED', '✔ Accept Order'],
  ACCEPTED: ['PREPARING', '🍳 Start Preparing'],
  PREPARING: ['READY', '🔔 Mark Ready'],
  READY: ['COMPLETED', '✅ Handed Over']
};

async function api(path, opts = {}, attempt = 0) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000); // API timeout
  try {
      const res = await fetch(apiUrl(path), {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
        credentials: API_BASE ? 'omit' : 'include',
      signal: ctrl.signal,
      ...opts
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong');
    return data;
  } catch (e) {
    // Retry once on network/timeout for safe GET requests
    if (attempt === 0 && (!opts.method || opts.method === 'GET') && e.name === 'AbortError')
      return api(path, opts, 1);
    throw e.name === 'AbortError' ? new Error('Request timed out. Check connection and retry.') : e;
  } finally { clearTimeout(timer); }
}
const staffHeaders = () => (staffPin && staffPin !== '__cookie__' ? { 'x-staff-pin': staffPin } : {});
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const debouncedRenderMenu = debounce(() => renderMenu(), 220);
const debouncedRenderStaff = debounce(() => renderStaff(), 220);

/* Button ripple + fly-to-cart + badge bounce */
document.addEventListener('click', e => {
  const btn = e.target.closest('.btn');
  if (!btn) return;
  const r = btn.getBoundingClientRect();
  const ripple = document.createElement('span');
  ripple.className = 'ripple';
  ripple.style.left = (e.clientX - r.left) + 'px';
  ripple.style.top = (e.clientY - r.top) + 'px';
  btn.appendChild(ripple);
  setTimeout(() => ripple.remove(), 650);
});
function flyToCart(emoji, event) {
  if (!event) return;
  const target = $('cartCount').getBoundingClientRect();
  const dot = document.createElement('div');
  dot.className = 'fly-dot';
  dot.textContent = emoji;
  dot.style.left = event.clientX + 'px';
  dot.style.top = event.clientY + 'px';
  document.body.appendChild(dot);
  dot.animate([
    { transform: 'translate(-50%,-50%) scale(1) rotate(0deg)', opacity: 1 },
    { transform: `translate(${target.left + target.width / 2 - event.clientX}px, ${target.top - event.clientY - 70}px) scale(.75) rotate(18deg)`, opacity: 1, offset: .65 },
    { transform: `translate(${target.left + target.width / 2 - event.clientX}px, ${target.top + target.height / 2 - event.clientY}px) scale(.25) rotate(40deg)`, opacity: .35 }
  ], { duration: 720, easing: 'cubic-bezier(.22,1,.36,1)' }).onfinish = () => {
    dot.remove();
    const badge = $('cartCount');
    badge.classList.remove('bounce'); void badge.offsetWidth; badge.classList.add('bounce');
  };
}
function countUp(el, value, suffix = '') {
  if (!el) return;
  const from = parseInt(el.dataset.v || '0', 10) || 0;
  el.dataset.v = value;
  const t0 = performance.now(), dur = 650;
  const tick = now => {
    const p = Math.min(1, (now - t0) / dur);
    el.textContent = Math.round(from + (value - from) * (1 - Math.pow(1 - p, 3))) + suffix;
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
const revealObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { en.target.classList.add('revealed'); revealObserver.unobserve(en.target); } }), { threshold: .12 })
  : null;
function observeReveals() {
  if (!revealObserver) return;
  document.querySelectorAll('.panel:not(.revealed), .hero-card:not(.revealed)')
    .forEach(el => { el.classList.add('reveal'); revealObserver.observe(el); });
}

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = msg;
  $('toasts').appendChild(el);
  setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 380); }, 5200);
}
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [880, 1174, 1568].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.15, ctx.currentTime + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.16 + 0.35);
      o.start(ctx.currentTime + i * 0.16); o.stop(ctx.currentTime + i * 0.16 + 0.4);
    });
  } catch (_) {}
}

/* ---------- Themes & canteen settings ---------- */
const THEMES = [
  ['orange','🧡 Sunset Orange','#f97316','#facc15'],
  ['green','💚 Fresh Green','#16a34a','#a3e635'],
  ['purple','💜 Royal Purple','#7c3aed','#f472b6'],
  ['ocean','💙 Ocean Blue','#0284c7','#22d3ee'],
  ['rose','🌹 Rose Red','#e11d48','#fb923c'],
  ['midnight','🌙 Midnight Dark','#f59e0b','#38bdf8']
];
let canteenTheme = 'orange', selectedSettingsTheme = 'orange';
function applyTheme(theme, saveLocal) {
  document.documentElement.dataset.theme = theme;
  if (saveLocal) localStorage.setItem('cl_theme', theme);
}
function themeGridHtml(selected, onclickFn) {
  return THEMES.map(([id, label, c1, c2]) =>
    `<button class="theme-swatch ${id === selected ? 'selected' : ''}" onclick="${onclickFn}('${id}')">
       <span class="dots"><i style="background:${c1}"></i><i style="background:${c2}"></i></span>${label}
     </button>`).join('');
}
function openThemePicker() {
  const current = document.documentElement.dataset.theme || 'orange';
  $('themeGrid').innerHTML = themeGridHtml(current, 'pickTheme');
  $('themeModal').classList.remove('hidden'); observeStagger();
}
function pickTheme(theme) {
  applyTheme(theme, true);
  $('themeGrid').innerHTML = themeGridHtml(theme, 'pickTheme');
  toast('Theme changed 🎨', 'success');
}
function applyBranding(cfg) {
  if (cfg.canteenName) saveCanteen(cfg.canteenName, location.origin, true);
  if (cfg.canteenName) {
    $('brandName').textContent = cfg.canteenName;
    document.title = cfg.canteenName + ' — CanteenLive';
  }
  if (cfg.tagline) $('brandTagline').textContent = cfg.tagline;
  if (cfg.theme) {
    canteenTheme = cfg.theme;
    if (!localStorage.getItem('cl_theme')) applyTheme(cfg.theme, false);
  }
}
async function openSettings() {
  try {
    const cfg = await api('/api/config');
    $('setName').value = cfg.canteenName || '';
    $('setTagline').value = cfg.tagline || '';
    $('setPublicUrl').value = cfg.publicUrl || '';
    selectedSettingsTheme = cfg.theme || 'orange';
    $('settingsThemeGrid').innerHTML = themeGridHtml(selectedSettingsTheme, 'pickSettingsTheme');
    $('settingsModal').classList.remove('hidden');
  } catch (e) { toast(esc(e.message), 'error'); }
}
function pickSettingsTheme(theme) {
  selectedSettingsTheme = theme;
  applyTheme(theme, false); // live preview
  $('settingsThemeGrid').innerHTML = themeGridHtml(theme, 'pickSettingsTheme');
}
async function saveSettings() {
  try {
    const r = await api('/api/staff/settings', { method: 'PATCH', headers: staffHeaders(),
      body: JSON.stringify({ canteenName: $('setName').value, tagline: $('setTagline').value, theme: selectedSettingsTheme, publicUrl: $('setPublicUrl').value }) });
    applyBranding(r);
    applyTheme(r.theme, true);
    closeModal('settingsModal');
    toast('Canteen settings saved ⚙️ Students see the new name/theme live.', 'success');
  } catch (e) { toast(esc(e.message), 'error'); }
}

/* ---------- Views ---------- */
function showView(name) {
  ['order', 'my', 'staff'].forEach(v => {
    $('view-' + v).classList.toggle('hidden', v !== name);
    $('tab-' + v).classList.toggle('active', v === name);
  });
  const view = $('view-' + name);
  view.classList.remove('view-enter'); void view.offsetWidth; view.classList.add('view-enter');
  observeReveals();
  if (name === 'my') loadMyOrders();
  if (name === 'staff' && staffPin) loadStaff();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function closeModal(id) { $(id).classList.add('hidden'); }

/* ---------- Menu ---------- */
async function loadMenu() {
  const data = await api('/api/menu');
  menu = data.menu;
  renderCategories();
  renderMenu();
  renderCart();
  if (staffPin) renderMenuControl();
}
function renderCategories() {
  const cats = ['All', ...new Set(menu.map(m => m.category))];
  $('categoryChips').innerHTML = cats.map(c =>
    `<button class="chip ${c === activeCategory ? 'active' : ''}" onclick="setCategory('${esc(c)}')">${esc(c)}</button>`).join('');
}
function setCategory(c) { activeCategory = c; renderCategories(); renderMenu(); }

function renderMenu() {
  const q = ($('searchInput').value || '').toLowerCase();
  const vegOnly = $('vegOnly').checked;
  const sort = $('sortSel').value;
  let items = menu.filter(m =>
    (activeCategory === 'All' || m.category === activeCategory) &&
    (!vegOnly || m.veg) &&
    (m.name + ' ' + m.desc + ' ' + m.category).toLowerCase().includes(q));
  if (sort === 'price-low') items.sort((a, b) => a.price - b.price);
  else if (sort === 'price-high') items.sort((a, b) => b.price - a.price);
  else if (sort === 'fast') items.sort((a, b) => a.prepMins - b.prepMins);
  else items.sort((a, b) => b.rating - a.rating);

  $('menuCount').textContent = `· ${items.length} items`;
  $('menuGrid').innerHTML = items.length ? items.map((m, i) => {
    const qty = cart[m.id] || 0;
    const soldOut = !m.available || m.stock <= 0;
    return `<article class="food-card ${soldOut ? 'sold-out' : ''}" style="--i:${i}">
      <div class="food-visual">${m.image
        ? `<img class="food-img" src="${esc(m.image)}" alt="${esc(m.name)}" loading="lazy" decoding="async" onerror="this.outerHTML='<span class=food-emoji>${esc(m.emoji)}</span>'">`
        : `<span class="food-emoji" style="--i:${i}">${esc(m.emoji)}</span>`}</div>
      <div class="food-body">
        <div class="food-top">
          <div class="food-name">${m.veg ? '<span class="veg-dot"></span> ' : '🔴 '}${esc(m.name)}</div>
          <span>⭐ ${m.rating}</span>
        </div>
        <div class="food-desc">${esc(m.desc)}</div>
        <div class="food-meta">
          <span>⏱ ${m.prepMins} min</span><span>${esc(m.category)}</span>
          <span class="${m.stock <= 5 && !soldOut ? 'stock-low' : ''}">${soldOut ? 'Sold out' : m.stock <= 5 ? `Only ${m.stock} left!` : `${m.stock} available`}</span>
        </div>
        <div class="food-foot">
          <span class="price">${money(m.price)}</span>
          ${soldOut ? '<button class="btn" disabled>Sold Out</button>'
            : qty === 0 ? `<button class="btn primary" onclick="changeQty('${m.id}',1,event)">ADD +</button>`
            : `<div class="qty-ctrl">
                 <button onclick="changeQty('${m.id}',-1,event)">−</button><b>${qty}</b>
                 <button onclick="changeQty('${m.id}',1,event)">+</button>
               </div>`}
        </div>
      </div>
    </article>`;
  }).join('') : `<div class="empty-state"><span class="empty-emoji">🔍🍽️</span>
      <b>Nothing found</b><p>Try another search or category.</p></div>`;
}

/* ---------- Cart ---------- */
function changeQty(id, delta, event) {
  const item = menu.find(m => m.id === id);
  if (delta > 0 && item) flyToCart(item.emoji, event);
  const next = (cart[id] || 0) + delta;
  if (item && next > item.stock) { toast(`Only ${item.stock} × ${esc(item.name)} available.`, 'error'); return; }
  if (next <= 0) delete cart[id]; else cart[id] = Math.min(20, next);
  localStorage.setItem('cl_cart', JSON.stringify(cart));
  renderMenu(); renderCart();
}
function cartLines() {
  return Object.entries(cart).map(([id, qty]) => {
    const m = menu.find(x => x.id === id);
    return m ? { ...m, qty } : null;
  }).filter(Boolean);
}
function renderCart() {
  const lines = cartLines();
  const count = lines.reduce((s, l) => s + l.qty, 0);
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const gst = Math.round(subtotal * 0.05);
  $('cartCount').textContent = count;
  $('mobileCartBar').classList.toggle('hidden', count === 0);
  $('mobileCartText').textContent = `${count} item${count > 1 ? 's' : ''} · ${money(subtotal + gst)}`;
  $('cartItems').innerHTML = lines.length ? lines.map(l => `
    <div class="cart-line">
      <div>${esc(l.emoji)} <b>${esc(l.name)}</b><br><small class="muted">${money(l.price)} each</small></div>
      <div class="qty-ctrl">
        <button onclick="changeQty('${l.id}',-1)">−</button><b>${l.qty}</b>
        <button onclick="changeQty('${l.id}',1)">+</button>
      </div>
      <b>${money(l.price * l.qty)}</b>
    </div>`).join('')
    : '<div class="empty-state"><span class="empty-emoji">🛒</span><b>Cart is empty</b><p>Add something tasty 👈</p></div>';
  $('cartSummary').classList.toggle('hidden', !lines.length);
  $('cartSubtotal').textContent = money(subtotal);
  $('cartGst').textContent = money(gst);
  $('cartTotal').textContent = money(subtotal + gst);
}

/* ---------- Checkout ---------- */
let checkoutIdemKey = '';
function openCheckout() {
  checkoutIdemKey = 'order-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  const lines = cartLines();
  if (!lines.length) return;
  $('coName').value = localStorage.getItem('cl_name') || '';
  $('coPhone').value = localStorage.getItem('cl_phone') || '';
  $('checkoutItems').innerHTML = lines.map(l =>
    `<div class="row"><span>${esc(l.emoji)} ${esc(l.name)} × ${l.qty}</span><b>${money(l.price * l.qty)}</b></div>`).join('');
  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  $('coTotal').textContent = money(subtotal + Math.round(subtotal * 0.05));
  $('checkoutModal').classList.remove('hidden');
}
async function placeOrder() {
  const btn = $('placeBtn');
  btn.disabled = true; btn.classList.add('loading'); btn.textContent = 'Placing order…';
  try {
    const { order } = await api('/api/orders', {
      method: 'POST',
      headers: { 'Idempotency-Key': checkoutIdemKey },
      body: JSON.stringify({
        customerName: $('coName').value,
        phone: $('coPhone').value,
        payment: $('coPayment').value,
        pickup: $('coPickup').value,
        note: $('coNote').value,
        items: cartLines().map(l => ({ id: l.id, qty: l.qty }))
      })
    });
    localStorage.setItem('cl_name', order.customerName);
    localStorage.setItem('cl_phone', order.phone);
    cart = {}; localStorage.removeItem('cl_cart');
    closeModal('checkoutModal');
    $('successToken').textContent = order.token;
    $('successCode').textContent = order.pickupCode;
    $('successEta').textContent = order.etaMins;
    $('successModal').classList.remove('hidden');
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    await Promise.all([loadMenu(), loadMyOrders(), loadStats()]);
  } catch (e) {
    toast(esc(e.message), 'error');
  } finally {
    btn.disabled = false; btn.classList.remove('loading'); btn.textContent = '✅ Place Order';
  }
}

/* ---------- My orders ---------- */
const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY', 'COMPLETED'];
const STEP_LABEL = { PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Preparing', READY: 'Ready 🎉', COMPLETED: 'Picked up' };

async function loadMyOrders() {
  const phone = localStorage.getItem('cl_phone') || '';
  if (!phone) {
    $('myOrders').innerHTML = `<div class="order-card center">
      <p style="font-size:2.4rem;margin:.4rem">🧾</p>
      <p>No orders yet on this device.</p>
      <button class="btn primary" onclick="showView('order')">Order Food →</button></div>`;
    return;
  }
  try {
    const data = await api('/api/orders?phone=' + encodeURIComponent(phone));
    myOrders = data.orders;
    renderMyOrders();
  } catch (e) { toast(esc(e.message), 'error'); }
}

function renderMyOrders() {
  const active = myOrders.filter(o => !['COMPLETED', 'CANCELLED'].includes(o.status)).length;
  $('myBadge').textContent = active;
  $('myBadge').classList.toggle('hidden', active === 0);

  // Alert when an order becomes READY
  for (const o of myOrders) {
    if (!firstMyLoad && prevMyStatus[o.id] && prevMyStatus[o.id] !== 'READY' && o.status === 'READY') {
      toast(`🎉 <b>${esc(o.token)} is READY!</b><br>Show pickup code <b>${esc(o.pickupCode)}</b> at the counter.`, 'success');
      beep();
      if ('Notification' in window && Notification.permission === 'granted')
        new Notification('CanteenLive: Order ready 🎉', { body: `${o.token} is ready. Pickup code ${o.pickupCode}` });
    }
    prevMyStatus[o.id] = o.status;
  }
  firstMyLoad = false;

  $('myOrders').innerHTML = myOrders.length ? myOrders.map((o, i) => {
    const stepIdx = STEPS.indexOf(o.status);
    const timeline = o.status === 'CANCELLED'
      ? '<div class="ready-banner" style="background:#fee2e2;border-color:#dc2626;color:#7f1d1d">❌ This order was cancelled. Stock has been released.</div>'
      : `<div class="timeline">${STEPS.map((s, i) =>
          `<div class="tstep ${i < stepIdx ? 'done' : i === stepIdx ? 'now' : ''}">${STEP_LABEL[s]}</div>`).join('')}</div>`;
    return `<article class="order-card" style="--i:${i}">
      <div class="order-head">
        <div><span class="order-token">${esc(o.token)}</span>
          <span class="muted"> · pickup code <b>${esc(o.pickupCode)}</b> · ${new Date(o.createdAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span></div>
        <span class="status-pill st-${o.status}">${STATUS_LABEL[o.status]}</span>
      </div>
      ${o.status === 'READY' ? `<div class="ready-banner">🎉 Your food is ready! Come to the counter with token ${esc(o.token)} + code ${esc(o.pickupCode)}</div>` : ''}
      ${timeline}
      <div class="order-items">${o.items.map(l => `${esc(l.emoji)} ${esc(l.name)} × ${l.qty}`).join(' &nbsp;·&nbsp; ')}</div>
      <div class="row"><span class="muted">${esc(o.payment)} · Pickup: ${esc(o.pickup)}${o.note ? ' · “' + esc(o.note) + '”' : ''}</span>
        <b>${money(o.total)}</b></div>
      ${!['COMPLETED', 'CANCELLED', 'READY'].includes(o.status)
        ? `<p class="muted small">⏱ Estimated ready in ~${o.etaMins} min from order time</p>` : ''}
      <div class="order-actions">
        ${['PLACED', 'ACCEPTED'].includes(o.status)
          ? `<button class="btn danger-ghost" onclick="cancelOrder('${o.id}')">Cancel Order</button>` : ''}
        <button class="btn" onclick="reorder('${o.id}')">↻ Reorder</button>
        <button class="btn" onclick="window.print()">🖨 Print Receipt</button>
      </div>
    </article>`;
  }).join('') : '<p class="muted">No orders found for your number yet.</p>';
}

async function cancelOrder(id) {
  if (!confirm('Cancel this order?')) return;
  try {
    await api(`/api/orders/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ phone: localStorage.getItem('cl_phone') || '' })
    });
    toast('Order cancelled.', 'success');
    await Promise.all([loadMyOrders(), loadMenu(), loadStats()]);
  } catch (e) { toast(esc(e.message), 'error'); }
}
function reorder(id) {
  const o = myOrders.find(x => x.id === id);
  if (!o) return;
  cart = {};
  for (const l of o.items) if (menu.find(m => m.id === l.id)) cart[l.id] = l.qty;
  localStorage.setItem('cl_cart', JSON.stringify(cart));
  renderMenu(); renderCart(); showView('order');
  toast('Items added to cart 🛒', 'success');
}

/* ---------- Stats / hero ---------- */
async function loadStats() {
  try {
    const data = await api('/api/stats');
    stats = data.stats;
    renderStats();
  } catch (_) {}
}
function renderStats() {
  if (!stats) return;
  $('statWait').textContent = '~' + stats.estimatedWaitMins + ' min';
  countUp($('statQueue'), stats.activeOrders);
  $('statRush').textContent = stats.rushLevel.replace(' rush', '');
  countUp($('statDone'), stats.completedToday);
}
async function loadHeroLive() {
  // Public live snapshot comes from stats; detailed tokens need staff, so show summary cards.
  if (!stats) await loadStats();
  if (!stats) return;
  $('heroLive').innerHTML = `
    <div class="live-row"><span>🍳 Now preparing</span><span class="token-chip">${stats.preparing} order${stats.preparing === 1 ? '' : 's'}</span></div>
    <div class="live-row"><span>🔔 Ready for pickup</span><span class="token-chip">${stats.ready} order${stats.ready === 1 ? '' : 's'}</span></div>
    <div class="live-row"><span>🧾 Total in live queue</span><span class="token-chip">${stats.activeOrders}</span></div>
    <div class="live-row"><span>⏱ Average prep time</span><span class="token-chip">~${stats.avgPrepMins} min</span></div>
    <p class="muted small" style="margin:.8rem 0 0">Order now and your token joins this queue instantly — staff see it the same second.</p>`;
}

/* ---------- First-run setup ---------- */
async function checkSetup() {
  try {
    const cfg = await api('/api/config');
    applyBranding(cfg);
    if (!cfg.setupComplete) { $('setupModal').classList.remove('hidden'); return false; }
    return true;
  } catch (_) { return true; }
}
async function completeSetup() {
  const pin = $('setupPin').value, pin2 = $('setupPin2').value;
  if (pin !== pin2) { toast('PINs do not match.', 'error'); return; }
  const btn = $('setupBtn');
  btn.classList.add('loading'); btn.textContent = 'Setting up…';
  try {
    await api('/api/setup', { method: 'POST', body: JSON.stringify({
      canteenName: $('setupName').value, pin, includeDefaultMenu: $('setupMenu').checked }) });
    closeModal('setupModal');
    toast('Setup complete 🎉 Login as staff with your new PIN.', 'success');
    await Promise.all([loadMenu(), loadStats()]); loadHeroLive(); connectLive(); observeReveals();
  } catch (e) { toast(esc(e.message), 'error'); }
  finally { btn.classList.remove('loading'); btn.textContent = 'Complete Setup →'; }
}
function openChangePin() { $('changePinModal').classList.remove('hidden'); }
async function changePin() {
  try {
    await api('/api/staff/change-pin', { method: 'POST', headers: staffHeaders(),
      body: JSON.stringify({ currentPin: $('cpCurrent').value, newPin: $('cpNew').value }) });
    closeModal('changePinModal');
    toast('Staff PIN updated 🔑', 'success');
  } catch (e) { toast(esc(e.message), 'error'); }
}

/* ---------- Staff ---------- */
async function staffLogin() {
  const btn = $('loginBtn');
  btn.classList.add('loading'); btn.textContent = 'Opening queue…';
  try {
    await api('/api/staff/login', { method: 'POST', body: JSON.stringify({ pin: $('pinInput').value.trim() }) });
    staffPin = API_BASE ? $('pinInput').value.trim() : '__cookie__';
    sessionStorage.setItem('cl_pin', staffPin);
    await loadStaff(true);
    toast('Welcome! Live queue is open 👨‍🍳', 'success');
  } catch (e) {
    staffPin = '';
    const card = document.querySelector('.gate-card');
    card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
    toast(esc(e.message), 'error');
  } finally {
    btn.classList.remove('loading'); btn.textContent = 'Open Live Queue →';
  }
}
async function staffLogout() {
  try { await api('/api/staff/logout', { method: 'POST', body: '{}' }); } catch (_) {}
  staffPin = ''; sessionStorage.removeItem('cl_pin');
  $('staffGate').classList.remove('hidden');
  $('staffDash').classList.add('hidden');
}
async function loadStaff(throwOnError) {
  try {
    const data = await api('/api/staff/orders', { headers: staffHeaders() });
    staffOrders = data.orders;
    stats = data.stats;
    $('staffGate').classList.add('hidden');
    $('staffDash').classList.remove('hidden');
    renderStats(); renderStaff(); renderMenuControl(); loadAnalytics(); observeStagger();
  } catch (e) {
    if (throwOnError) throw e;
  }
}
function waitingMins(o) { return Math.max(0, Math.round((Date.now() - new Date(o.createdAt)) / 60000)); }

function renderStaff() {
  if (!stats) return;
  $('staffStats').innerHTML = [
    ['🧾 Orders today', stats.ordersToday],
    ['🔴 Live queue', stats.activeOrders],
    ['🍳 Preparing', stats.preparing],
    ['🔔 Ready', stats.ready],
    ['✅ Completed', stats.completedToday],
    ['💰 Revenue today', money(stats.revenueToday)],
    ['⏱ Avg prep', '~' + stats.avgPrepMins + ' min'],
    ['📈 Rush', stats.rushLevel]
  ].map(([label, val], i) => `<div class="stat-card" style="--i:${i}"><b>${val}</b><small>${label}</small></div>`).join('');

  const q = ($('staffSearch').value || '').toLowerCase();
  const match = o => !q || (o.token + ' ' + o.customerName + ' ' + o.phone).toLowerCase().includes(q);
  const cols = ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'];
  $('kanban').innerHTML = cols.map(status => {
    const list = staffOrders.filter(o => o.status === status && match(o));
    return `<div class="kcol">
      <h4>${STATUS_LABEL[status]} <span class="badge">${list.length}</span></h4>
      ${list.length ? list.map((o, i) => {
        const w = waitingMins(o);
        const next = NEXT[o.status];
        return `<div class="kcard" style="--i:${i}">
          <div class="order-head">
            <span class="order-token">${esc(o.token)}</span>
            <span class="waiting ${w >= 15 ? 'late' : ''}">⏱ ${w} min${w >= 15 ? ' · LATE' : ''}</span>
          </div>
          <div><b>${esc(o.customerName)}</b> <span class="muted">· ${esc(o.phone)}</span></div>
          <ul>${o.items.map(l => `<li>${esc(l.emoji)} ${esc(l.name)} × <b>${l.qty}</b></li>`).join('')}</ul>
          ${o.note ? `<div class="note">📝 ${esc(o.note)}</div>` : ''}
          <div class="row"><span class="muted">${esc(o.payment)} · ${esc(o.pickup)} · code ${esc(o.pickupCode)}</span><b>${money(o.total)}</b></div>
          ${next ? `<button class="btn ${o.status === 'READY' ? 'green' : 'primary'}"
              onclick="advanceOrder('${o.id}','${next[0]}')">${next[1]}</button>` : ''}
          <button class="btn danger-ghost" onclick="staffCancel('${o.id}')">Cancel</button>
        </div>`;
      }).join('') : '<div class="empty-state"><span class="empty-emoji">🍃</span>No orders here</div>'}
    </div>`;
  }).join('');

  const top = stats.topItems || [];
  const maxQty = Math.max(1, ...top.map(t => t.qty));
  $('insights').innerHTML = `
    <p><b>🏆 Most ordered today</b></p>
    ${top.length ? top.map(t => `<div class="bar-row"><span>${esc(t.name)}</span>
      <span class="bar"><i style="width:${Math.round(t.qty / maxQty * 100)}%"></i></span><b>${t.qty}</b></div>`).join('')
      : '<p class="muted">No orders yet today.</p>'}
    <p class="muted small">Tip: pre-prep the top item before the lunch rush to cut waiting time.</p>`;

  const history = staffOrders.filter(o => ['COMPLETED', 'CANCELLED'].includes(o.status) && match(o))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)).slice(0, 20);
  $('historyList').innerHTML = history.length ? history.map(o => `
    <div class="hist-row">
      <span><b>${esc(o.token)}</b> · ${esc(o.customerName)} · ${o.items.map(l => esc(l.name) + ' ×' + l.qty).join(', ')}</span>
      <span><span class="status-pill st-${o.status}">${STATUS_LABEL[o.status]}</span> <b>${money(o.total)}</b></span>
    </div>`).join('') : '<p class="muted">Nothing completed yet.</p>';
}

async function advanceOrder(id, status) {
  // Optimistic UI: move the card instantly, roll back if server rejects
  const order = staffOrders.find(o => o.id === id);
  const prev = order && order.status;
  if (order) { order.status = status; renderStaff(); }
  try {
    await api(`/api/staff/orders/${id}/status`, {
      method: 'PATCH', headers: staffHeaders(), body: JSON.stringify({ status })
    });
    await loadStaff();
  } catch (e) {
    if (order) { order.status = prev; renderStaff(); }
    toast(esc(e.message), 'error');
  }
}
async function staffCancel(id) {
  if (!confirm('Cancel this order and release stock?')) return;
  try {
    await api(`/api/orders/${id}/cancel`, { method: 'POST', headers: staffHeaders(), body: '{}' });
    await Promise.all([loadStaff(), loadMenu()]);
  } catch (e) { toast(esc(e.message), 'error'); }
}

/* ---------- Staff menu control ---------- */
function renderMenuControl() {
  if (!$('menuControl')) return;
  $('menuControl').innerHTML = `
    <div class="mc-row muted small"><b>Item</b><b>Price ₹</b><b>Stock</b><b>On</b><b></b><b></b></div>` +
    menu.map(m => `<div class="mc-row">
      <span>${m.image ? `<img class="mc-thumb" src="${esc(m.image)}" alt="" loading="lazy">` : esc(m.emoji)} <b>${esc(m.name)}</b><br><small class="muted">${esc(m.category)}</small></span>
      <input type="number" min="1" value="${m.price}" onchange="updateMenuItem('${m.id}',{price:this.value})">
      <input type="number" min="0" value="${m.stock}" onchange="updateMenuItem('${m.id}',{stock:this.value})">
      <label class="switch"><input type="checkbox" ${m.available ? 'checked' : ''}
        onchange="updateMenuItem('${m.id}',{available:this.checked})"><i></i></label>
      <button class="btn" title="Edit item (name, price, image…)" onclick="openEditItem('${m.id}')">✏️ Edit</button>
      <button class="btn danger-ghost" title="Delete item" onclick="deleteMenuItem('${m.id}')">🗑</button>
    </div>`).join('');
}
async function updateMenuItem(id, patch) {
  const item = menu.find(m => m.id === id); // optimistic local update
  if (item) { Object.assign(item, patch); renderMenu(); }
  try {
    await api(`/api/staff/menu/${id}`, { method: 'PATCH', headers: staffHeaders(), body: JSON.stringify(patch) });
    await loadMenu();
    toast('Menu updated — students see it live ✅', 'success');
  } catch (e) { toast(esc(e.message), 'error'); }
}
async function deleteMenuItem(id) {
  if (!confirm('Remove this item from the menu?')) return;
  try {
    await api(`/api/staff/menu/${id}`, { method: 'DELETE', headers: staffHeaders() });
    await loadMenu();
  } catch (e) { toast(esc(e.message), 'error'); }
}
function openAddItem() { $('addItemModal').classList.remove('hidden'); }
async function addMenuItem() {
  try {
    await api('/api/staff/menu', {
      method: 'POST', headers: staffHeaders(),
      body: JSON.stringify({
        name: $('aiName').value, price: $('aiPrice').value, emoji: $('aiEmoji').value,
        category: $('aiCategory').value, stock: $('aiStock').value,
        prepMins: $('aiPrep').value, veg: $('aiVeg').value === 'true', desc: $('aiDesc').value
      })
    });
    closeModal('addItemModal');
    await loadMenu();
    toast('New item is live on the menu 🎉', 'success');
  } catch (e) { toast(esc(e.message), 'error'); }
}

/* ---------- Real-time (SSE) ---------- */
function connectLive() {
  if (API_BASE) {
    const refresh = async () => {
      await loadStats(); loadHeroLive();
      if (localStorage.getItem('cl_phone')) await loadMyOrders();
      if (staffPin) await loadStaff();
    };
    $('livePill').classList.remove('off');
    $('liveText').textContent = 'LIVE SYNC';
    refresh().catch(() => { $('livePill').classList.add('off'); $('liveText').textContent = 'Reconnecting…'; });
    if (!window.__canteenPoll) window.__canteenPoll = setInterval(() => refresh().catch(() => {}), 6000);
    return;
  }
  const es = new EventSource(apiUrl('/api/events'));
  const refresh = async () => {
    await loadStats(); loadHeroLive();
    if (localStorage.getItem('cl_phone')) loadMyOrders();
    if (staffPin) loadStaff();
  };
  es.addEventListener('connected', e => {
    $('livePill').classList.remove('off');
    $('liveText').textContent = 'LIVE';
    try { stats = JSON.parse(e.data).stats; renderStats(); loadHeroLive(); } catch (_) {}
  });
  es.addEventListener('order_created', e => {
    const d = JSON.parse(e.data);
    if (staffPin) { toast(`🔔 <b>New order ${esc(d.token)}</b> just arrived!`); beep(); }
    refresh();
  });
  es.addEventListener('order_updated', refresh);
  es.addEventListener('menu_updated', () => { loadMenu(); refresh(); });
  es.addEventListener('settings_updated', e => { applyBranding(JSON.parse(e.data)); });
  es.onerror = () => {
    $('livePill').classList.add('off');
    $('liveText').textContent = 'Reconnecting…';
  };
}

/* ---------- Init ---------- */
(async function init() {
  if (localStorage.getItem('cl_theme')) applyTheme(localStorage.getItem('cl_theme'), false);
  const ready = await checkSetup();
  if (!ready) return;
  await loadMenu();
  await loadStats();
  loadHeroLive();
  if (localStorage.getItem('cl_phone')) loadMyOrders();
  if (staffPin) loadStaff();
  connectLive();
  initHeroGL();
  observeStagger();
  onScrollMotion();
  setInterval(() => { if (staffPin) renderStaff(); }, 60000); // refresh waiting timers
})();

/* ============================================================
   v4: WebGL hero · scroll-linked motion · stagger · tilt
   ============================================================ */
let heroGLState = null;
function accentRGB() {
  const hex = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
  const m = hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) return [0.98, 0.45, 0.09];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function initHeroGL() {
  const canvas = $('heroGL');
  if (!canvas || heroGLState) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false });
  if (!gl) return; // graceful fallback: CSS gradient hero stays
  const vs = `attribute vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;
  const fs = `
    precision mediump float;
    uniform vec2 uRes; uniform float uTime; uniform vec2 uMouse; uniform vec3 uAccent;
    float blob(vec2 uv, vec2 c, float r){ return smoothstep(r, 0.0, length(uv - c)); }
    void main(){
      vec2 uv = gl_FragCoord.xy / uRes;
      uv.x *= uRes.x / uRes.y;
      float t = uTime * 0.22;
      vec2 m = uMouse; m.x *= uRes.x / uRes.y;
      float w = sin(uv.x * 3.1 + t * 2.0) * 0.5 + sin(uv.y * 4.3 - t * 1.6) * 0.5;
      float b1 = blob(uv, vec2(0.35 + 0.28 * sin(t), 0.72 + 0.18 * cos(t * 1.3)), 0.85);
      float b2 = blob(uv, vec2(1.25 + 0.3 * cos(t * 0.8), 0.25 + 0.2 * sin(t * 1.1)), 0.95);
      float b3 = blob(uv, m, 0.55);
      vec3 deep = uAccent * 0.32;
      vec3 mid = uAccent * 0.78;
      vec3 lite = mix(uAccent, vec3(1.0), 0.45);
      vec3 col = deep;
      col = mix(col, mid, clamp(b1 * 0.85 + w * 0.14, 0.0, 1.0));
      col = mix(col, lite, clamp(b2 * 0.55 + b3 * 0.5, 0.0, 1.0));
      float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898,78.233))) * 43758.5453) * 0.035;
      gl_FragColor = vec4(col + grain, 1.0);
    }`;
  function shader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src); gl.compileShader(sh);
    return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null;
  }
  const prog = gl.createProgram();
  const vsh = shader(gl.VERTEX_SHADER, vs), fsh = shader(gl.FRAGMENT_SHADER, fs);
  if (!vsh || !fsh) return;
  gl.attachShader(prog, vsh); gl.attachShader(prog, fsh); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uRes = gl.getUniformLocation(prog, 'uRes');
  const uTime = gl.getUniformLocation(prog, 'uTime');
  const uMouse = gl.getUniformLocation(prog, 'uMouse');
  const uAccent = gl.getUniformLocation(prog, 'uAccent');
  const state = { mouse: [0.72, 0.72], target: [0.72, 0.72], running: true };
  heroGLState = state;
  const hero = canvas.parentElement;
  hero.addEventListener('pointermove', e => {
    const r = hero.getBoundingClientRect();
    state.target = [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
    hero.style.setProperty('--mx', ((e.clientX - r.left) / r.width * 100) + '%');
    hero.style.setProperty('--my', ((e.clientY - r.top) / r.height * 100) + '%');
  });
  function resize() {
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.max(2, Math.round(r.width * dpr));
    canvas.height = Math.max(2, Math.round(r.height * dpr));
    gl.viewport(0, 0, canvas.width, canvas.height);
  }
  resize();
  window.addEventListener('resize', resize);
  new IntersectionObserver(es => { state.running = es[0].isIntersecting; }).observe(canvas);
  const t0 = performance.now();
  (function frame(now) {
    requestAnimationFrame(frame);
    if (!state.running || document.hidden) return;
    state.mouse[0] += (state.target[0] - state.mouse[0]) * 0.06;
    state.mouse[1] += (state.target[1] - state.mouse[1]) * 0.06;
    gl.uniform2f(uRes, canvas.width, canvas.height);
    gl.uniform1f(uTime, (now - t0) / 1000);
    gl.uniform2f(uMouse, state.mouse[0], state.mouse[1]);
    const [r, g, b] = accentRGB();
    gl.uniform3f(uAccent, r, g, b);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  })(t0);
}

/* Scroll-linked motion: progress bar, header shrink, hero parallax, back-to-top */
let scrollTicking = false;
function onScrollMotion() {
  if (scrollTicking) return;
  scrollTicking = true;
  requestAnimationFrame(() => {
    const max = document.documentElement.scrollHeight - innerHeight;
    const p = max > 0 ? Math.min(1, scrollY / max) : 0;
    document.documentElement.style.setProperty('--scroll', p.toFixed(4));
    document.body.classList.toggle('scrolled', scrollY > 24);
    const bt = $('backTop');
    if (bt) bt.classList.toggle('show', scrollY > 520);
    scrollTicking = false;
  });
}
window.addEventListener('scroll', onScrollMotion, { passive: true });

/* Stagger reveal: children cascade in when parent enters viewport */
const staggerObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver(es => es.forEach(en => {
      if (en.isIntersecting) { en.target.classList.add('revealed'); staggerObserver.unobserve(en.target); }
    }), { threshold: 0.12 })
  : null;
function observeStagger() {
  document.querySelectorAll('.hero-stats, .stat-cards, .analytics-cards, .theme-grid').forEach(parent => {
    [...parent.children].forEach((child, i) => child.style.setProperty('--i', i));
    parent.classList.add('stagger-parent');
    if (staggerObserver) staggerObserver.observe(parent);
    else parent.classList.add('revealed');
  });
  observeReveals();
}

/* Micro-interaction: subtle 3D tilt on food cards */
document.addEventListener('pointermove', e => {
  const card = e.target.closest && e.target.closest('.food-card');
  document.querySelectorAll('.food-card.tilting').forEach(c => {
    if (c !== card) { c.classList.remove('tilting'); c.style.transform = ''; }
  });
  if (!card || window.matchMedia('(hover: none)').matches) return;
  const r = card.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width - 0.5;
  const y = (e.clientY - r.top) / r.height - 0.5;
  card.classList.add('tilting');
  card.style.transform = `perspective(820px) rotateY(${x * 7}deg) rotateX(${-y * 7}deg) translateY(-6px)`;
});
document.addEventListener('pointerleave', () => {
  document.querySelectorAll('.food-card.tilting').forEach(c => { c.classList.remove('tilting'); c.style.transform = ''; });
}, true);


/* ============================================================
   QR connect + save for future (PWA + saved canteens)
   ============================================================ */
let connectInfo = null;
async function openQrConnect() {
  $('qrModal').classList.remove('hidden');
  renderSavedCanteens();
  try {
    connectInfo = await api('/api/connect-info');
    $('qrNote').textContent = connectInfo.note;
    const urls = [];
    if (connectInfo.publicUrl) urls.push([connectInfo.publicUrl, '🌍 Public URL (works anywhere)']);
    connectInfo.lanUrls.forEach(u => urls.push([u, '📶 Same Wi-Fi: ' + u]));
    if (!urls.some(([u]) => u === connectInfo.currentUrl))
      urls.push([connectInfo.currentUrl, '🔗 This address: ' + connectInfo.currentUrl]);
    $('qrUrlSelect').innerHTML = urls.map(([u, label]) =>
      `<option value="${esc(u)}">${esc(label)}</option>`).join('');
    renderQr();
  } catch (e) {
    $('qrNote').textContent = 'Could not load connection info. ' + e.message;
  }
}
function qrUrl() { return $('qrUrlSelect').value || location.origin; }
function renderQr() {
  const url = qrUrl();
  $('qrUrlText').textContent = url;
  try {
    window.CanteenQR.draw($('qrCanvas'), url, { pixels: 320, dark: '#14100c', light: '#ffffff' });
    $('qrCanvas').classList.remove('qr-pop'); void $('qrCanvas').offsetWidth;
    $('qrCanvas').classList.add('qr-pop');
  } catch (e) { toast('QR error: ' + esc(e.message), 'error'); }
}
async function copyQrLink() {
  try { await navigator.clipboard.writeText(qrUrl()); toast('Link copied 🔗 Share it with students.', 'success'); }
  catch (_) { toast(qrUrl()); }
}
function downloadQr() {
  const a = document.createElement('a');
  a.download = 'canteen-qr.png';
  a.href = $('qrCanvas').toDataURL('image/png');
  a.click();
}
function printQrPoster() {
  const name = ($('brandName').textContent || 'CanteenLive');
  const w = window.open('', '_blank');
  w.document.write(`<html><head><title>${name} QR</title><style>
    body{font-family:system-ui;text-align:center;padding:40px}
    h1{font-size:42px;margin:0} p{font-size:20px;color:#444}
    img{width:420px;height:420px} .url{font-weight:700;font-size:18px}</style></head>
    <body><h1>🍽️ ${name}</h1><p>Scan to order food. Track live. Skip the queue.</p>
    <img src="${$('qrCanvas').toDataURL('image/png')}">
    <p class="url">${qrUrl()}</p><p>After scanning, tap “Save App” to keep it on your home screen.</p>
    <script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}
function savedCanteens() {
  try { return JSON.parse(localStorage.getItem('cl_saved_canteens') || '[]'); } catch (_) { return []; }
}
function saveCanteen(name, url, silent) {
  const list = savedCanteens().filter(c => c.url !== url);
  list.unshift({ name, url, savedAt: new Date().toISOString() });
  localStorage.setItem('cl_saved_canteens', JSON.stringify(list.slice(0, 12)));
  if (!silent) { toast('Saved ⭐ Find it anytime in QR Connect → Saved canteens.', 'success'); renderSavedCanteens(); }
}
function saveCurrentCanteen() {
  saveCanteen($('brandName').textContent || 'CanteenLive', qrUrl(), false);
}
function removeSavedCanteen(url) {
  localStorage.setItem('cl_saved_canteens',
    JSON.stringify(savedCanteens().filter(c => c.url !== url)));
  renderSavedCanteens();
}
function renderSavedCanteens() {
  const el = $('savedCanteens');
  if (!el) return;
  const list = savedCanteens();
  el.innerHTML = '<h4>⭐ Saved canteens (future use)</h4>' + (list.length
    ? list.map(c => `<div class="rate-row"><span><b>${esc(c.name)}</b><br><small class="muted">${esc(c.url)}</small></span>
        <span><a class="btn" href="${esc(c.url)}">Open</a>
        <button class="btn danger-ghost" onclick="removeSavedCanteen('${esc(c.url)}')">✕</button></span></div>`).join('')
    : '<p class="muted small">None saved yet. Scan the QR once, then Save for Future.</p>');
}

/* PWA install ("Save App" -> home screen) */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; });
window.addEventListener('appinstalled', () => toast('CanteenLive saved to your home screen 📲', 'success'));
async function installApp() {
  if (deferredInstall) {
    deferredInstall.prompt();
    const choice = await deferredInstall.userChoice;
    if (choice.outcome === 'accepted') deferredInstall = null;
    return;
  }
  toast('To save: browser menu (⋮) → <b>Add to Home Screen / Install app</b>. On iPhone: Share → Add to Home Screen.', 'success');
}
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
