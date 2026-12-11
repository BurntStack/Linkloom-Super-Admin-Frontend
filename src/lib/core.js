/* Linkloom Super Admin: core runtime (router, store, helpers, overlays, icons).
   Screens live in src/screens/<Name>.jsx and are registered in src/screens/index.js. Money is always integer paise.
   React reads this module through the hooks in src/lib/hooks.js; the motion layer (src/lib/motion.js) works on the DOM. */
import { flushSync } from 'react-dom';
import data from '../data/state.js';

const LLD_DATA = data;
const LLD = {};
const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (s, c = document) => c.querySelector(s), $$ = (s, c = document) => [...c.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

/* ---------- money and dates ---------- */
const inr = (paise, o = {}) => {                       // 1250000 -> "₹12,500"; o.dec -> "₹12,500.00"; o.sign -> "−₹..."
  const neg = paise < 0, p = Math.abs(Math.round(paise || 0));
  const r = Math.floor(p / 100), d = String(p % 100).padStart(2, '0');
  const s = '₹' + r.toLocaleString('en-IN') + (o.dec ? '.' + d : '');
  return (neg || o.sign) ? '−' + s : s;
};
const compact = n => n >= 1e5 ? (n / 1e5).toFixed(n % 1e5 ? 1 : 0).replace(/\.0$/, '') + 'L' : n >= 1e3 ? Math.round(n / 1e3) + 'K' : String(n);
const D = s => new Date(s + (s.length === 10 ? 'T12:00:00+05:30' : ''));
const fmtDate = (s, o = {}) => D(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(o.year ? { year: 'numeric' } : {}), timeZone: 'Asia/Kolkata' });
const istDay = d => Math.floor((d.getTime() + 19800000) / 864e5);          // calendar day in IST
const daysLeft = s => istDay(D(s)) - istDay(new Date());
const ago = s => { const t = D(s).getTime(); if (!Number.isFinite(t)) return ''; const m = Math.max(0, Math.round((Date.now() - t) / 6e4)); if (m < 60) return m + ' min ago'; const h = Math.round(m / 60); if (h < 24) return h + ' h ago'; const d = Math.round(h / 24); return d === 1 ? 'yesterday' : d + ' days ago'; };

/* ---------- store: one in-memory state object, change events ---------- */
const subs = new Set();
let version = 0;
const store = {
  get s() { return LLD_DATA; },
  set(fn, why) { fn(LLD_DATA); version++; subs.forEach(f => { try { f(why); } catch (e) { console.error(e); } }); },
  on(f) { subs.add(f); return () => subs.delete(f); },
  get version() { return version; }
};

/* ---------- router: real paths, /name or /name/param (e.g. /accounts, /creator/<id>, /orders/disputes).
   route() decides which screen shows; <App> renders it. Each call makes a fresh outlet (nonce), so a screen always
   starts from a clean element. Links are plain <a href="/…">: a click on one inside the app moves with the History
   API instead of reloading, and back / forward work. Old links (#name-param) are moved to their path.
   The host must answer every path with index.html (vercel.json; Vite's dev server already does). ---------- */
const views = {};
let current = null, nonce = 0, booted = false;
const routeSubs = new Set();
const register = (name, def) => { views[name] = def; if (booted) route(); };
/* '#creator-12' or 'creator-12' (the old form) -> '/creator/12'; a path stays as it is */
const toPath = to => {
  const s = String(to || '');
  if (s.startsWith('/')) return s;
  const h = s.replace(/^#/, ''), i = h.indexOf('-');
  return '/' + (i < 0 ? h : h.slice(0, i) + '/' + h.slice(i + 1));
};
const parse = () => {
  const [name = '', ...rest] = location.pathname.replace(/^\/+|\/+$/g, '').split('/');
  return { name: decodeURIComponent(name), param: rest.length ? decodeURIComponent(rest.join('/')) : null };
};
const here = () => location.pathname + location.search;
/* the screen a signed-out visit asked for (a shared /creator/<id> link, a new tab): sign-in goes on there */
const AFTER = 'll-after-login';
const afterLogin = {
  set(p) { try { if (p && p !== '/' && !p.startsWith('/login')) sessionStorage.setItem(AFTER, p); } catch (e) { /* storage off */ } },
  take() { try { const p = sessionStorage.getItem(AFTER); sessionStorage.removeItem(AFTER); return p && p.startsWith('/') && !p.startsWith('//') ? p : null; } catch (e) { return null; } }
};
/* go to a screen (a new history entry); replace: the same, in place of this entry */
const go = to => { const p = toPath(to); if (p !== here()) history.pushState(null, '', p); route(); };
const replace = to => { const p = toPath(to); if (p !== here()) history.replaceState(null, '', p); route(); };
/* an old #name-param address (a bookmark, a shared link) becomes its path */
const fromHash = () => { const h = location.hash.replace(/^#/, ''), name = h.split('-')[0]; if (h && views[name]) { history.replaceState(null, '', toPath(h)); return true; } return false; };
function route() {
  fromHash();
  let { name, param } = parse();
  if (!views[name]) { name = LLD_DATA.session.signedIn ? 'home' : 'login'; param = null; }
  const v = views[name];
  if (v.auth !== false && !LLD_DATA.session.signedIn && name !== 'login') { afterLogin.set(here()); replace('/login'); return; }
  dispatchEvent(new Event('ll-route'));   // menus and motion close what belongs to the screen being left
  closeSheet(true);
  current = { name, param, view: v, focus: v.shell === 'focus', nonce: ++nonce };
  routeSubs.forEach(f => f());
}
const router = { get current() { return current; }, on(f) { routeSubs.add(f); return () => routeSubs.delete(f); } };
addEventListener('popstate', route);
addEventListener('hashchange', () => { if (fromHash()) route(); });
/* a click on a link to one of the app's screens: move without reloading. New tab / window, downloads, other sites
   and the API are left to the browser. */
function onLink(e) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
  const raw = a.getAttribute('href');
  if (!raw || raw.startsWith('#')) return;   // in-page anchors such as "Skip to content"
  const url = new URL(a.href, location.href);
  if (url.origin !== location.origin || !views[url.pathname.split('/')[1] || '']) return;
  e.preventDefault();
  go(url.pathname + url.search);
}

/* ---------- chrome numbers (side menu badges): read by the shell components ----------
   From GET /v1/admin/system/counts/ (see lib/live.js), and the admin's unread notifications. */
let badgeFns = null;
const setBadges = f => { badgeFns = f; };
const chrome = () => {
  const lv = LLD_DATA.live || {}, c = lv.counts || {}, b = badgeFns || {};
  const n = k => (b[k] ? b[k](c) || 0 : 0);
  return { verify: n('verify'), campaigns: n('campaigns'), moderation: n('moderation'), orders: n('orders'), support: n('support'), bell: lv.unread || 0 };
};

/* one letter, like the creator app: a two-letter avatar such as "AI" reads as an AI button */
const initials = n => (String(n || '').trim()[0] || '?').toUpperCase();

/* ---------- overlays ---------- */
/* A sheet is plain DOM on <body> (the motion layer watches for it). Its body is a React element, or a function
   ({ el, close }) => element; <SheetHost> renders it through a portal before the sheet is attached. */
let sheetEl = null, scrimEl = null, lastFocus = null, sheetKey = 0;
let portals = [];
const portalSubs = new Set();
const setPortals = next => { portals = next; portalSubs.forEach(f => f()); };
const sheets = { get list() { return portals; }, on(f) { portalSubs.add(f); return () => portalSubs.delete(f); } };
function openSheet({ title, body, wide }) {
  closeSheet(true);
  lastFocus = document.activeElement;
  scrimEl = document.createElement('div'); scrimEl.className = 'scrim'; scrimEl.addEventListener('click', () => closeSheet());
  sheetEl = document.createElement('aside'); sheetEl.className = 'sheet light'; sheetEl.setAttribute('role', 'dialog'); sheetEl.setAttribute('aria-modal', 'true'); sheetEl.setAttribute('aria-label', title);
  if (wide) sheetEl.style.width = 'min(720px,100%)';
  $('#app').inert = true; $('#focusRoot').inert = true;
  sheetEl.innerHTML = `<div class="sheet-h"><p class="t-h2">${esc(title)}</p><button class="ibtn" type="button" data-close aria-label="Close">${icon('close')}</button></div><div class="sheet-b"></div>`;
  const b = $('.sheet-b', sheetEl);
  if (typeof body === 'function') body = body({ el: b, close: closeSheet });   // a body that wants the sheet's element
  const key = ++sheetKey; sheetEl._key = key;
  const add = () => setPortals([...portals, { key, el: b, node: body }]);
  try { flushSync(add); } catch (e) { add(); }
  document.body.append(scrimEl, sheetEl);
  $('[data-close]', sheetEl).addEventListener('click', () => closeSheet());
  sheetEl.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
  requestAnimationFrame(() => { scrimEl && scrimEl.classList.add('on'); sheetEl && sheetEl.classList.add('on'); const f = $('input,button:not([data-close]),select,textarea,a', b) || (sheetEl && $('[data-close]', sheetEl)); f && f.focus({ preventScroll: true }); });
  return { el: b, close: closeSheet };
}
function closeSheet(instant) {
  if (!sheetEl) return;
  const s = sheetEl, c = scrimEl; sheetEl = scrimEl = null;
  $('#app').inert = false; $('#focusRoot').inert = false;
  const drop = () => { if (s._key) setPortals(portals.filter(p => p.key !== s._key)); s.remove(); c.remove(); };
  if (instant || RM) drop();
  else { s.classList.remove('on'); c.classList.remove('on'); setTimeout(drop, 500); }
  lastFocus && lastFocus.focus && lastFocus.focus({ preventScroll: true });
}
let toastT = 0;
function toast(msg, ic = 'check') {
  let t = $('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); }
  t.innerHTML = `${icon(ic)}<span>${esc(msg)}</span>`; t.querySelector('svg').style.cssText = 'width:18px;height:18px';
  requestAnimationFrame(() => t.classList.add('on')); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3200);
}

/* ---------- icons (24px grid, 1.8 stroke, round caps) ---------- */
const P = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z',
  search: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-4-4',
  bids: 'M4 7h12M4 12h9M4 17h6M17 14l3 3-3 3',
  active: 'M4 6h16v12H4zM4 10h16M9 14h6',
  wallet: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l12-3v3M16 13.5h2',
  chat: 'M4 5h16v11H9l-5 4z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  bell: 'M6 17V11a6 6 0 1 1 12 0v6l2 2H4zM10 21h4',
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
  arrow: 'M5 12h14M13 6l6 6-6 6', back: 'M19 12H5M11 6l-6 6 6 6', chevron: 'M9 6l6 6-6 6', down: 'M6 9l6 6 6-6',
  check: 'M5 12.5 10 17l9-10', close: 'M6 6l12 12M18 6 6 18',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z', shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z',
  upload: 'M12 16V4M7 9l5-5 5 5M4 20h16', filter: 'M4 6h16M7 12h10M10 18h4',
  cal: 'M4 6h16v14H4zM4 10h16M9 3v4M15 3v4', pin: 'M12 21s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  bookmark: 'M6 3h12v18l-6-4-6 4z', send: 'M4 12 20 4l-6 16-3-7z', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  flag: 'M5 21V4h11l-2 4 2 4H5', info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01', alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
  camera: 'M4 7h4l2-3h4l2 3h4v13H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', logout: 'M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10',
  brief: 'M3 6h18v12H3zM3 7l9 6 9-6',
  rail: 'M7 12h3M14 12h3M5 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM12 9.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5zM19 10a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
  coin: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9 8h6M9 11h6M11 8a3 3 0 0 1 0 6H9l4 3.5',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  cart: 'M3 4h2l2.4 11h10.2L20 8H6.3M9 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM17 20a1 1 0 1 0 0-2 1 1 0 0 0 0 2z',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14a6.5 6.5 0 0 1 3.5 6',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4', download: 'M12 4v12M7 11l5 5 5-5M4 20h16',
  star: 'M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.9z',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2', edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', refund: 'M4 9h11a5 5 0 0 1 0 10H8M4 9l4-4M4 9l4 4',
  verified: 'M12 3l2.4 1.8 3-.2.9 2.9 2.4 1.8-1 2.8 1 2.8-2.4 1.8-.9 2.9-3-.2L12 21l-2.4-1.8-3 .2-.9-2.9-2.4-1.8 1-2.8-1-2.8 2.4-1.8.9-2.9 3 .2zM8.5 12l2.4 2.4 4.6-4.8',
  paperclip: 'M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.5 3.5 0 0 1 5 5L10 17.5a2 2 0 0 1-3-3l7.5-7.5'
};
function icon(n, cls = '') {
  if (n === 'ig') return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.3" cy="6.7" r="1.1" fill="currentColor" stroke="none"/></svg>`;
  if (n === 'yt') return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2.5" y="5.5" width="19" height="13" rx="4"/><path d="M10 9.5v5l4.5-2.5z" fill="currentColor" stroke="none"/></svg>`;
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[n] || P.info}"/></svg>`;
}

/* ---------- motion API (implemented in motion.js; safe no-ops until then) ---------- */
const motion = { enter() {}, stagger() {}, count(el, to, fmt) { if (el) el.textContent = fmt ? fmt(to) : to; }, press() {}, swipe() { return () => {}; }, reveal() {}, celebrate() {}, flip(fn) { fn && fn(); } };

Object.assign(LLD, { RM, $, $$, esc, inr, compact, fmtDate, daysLeft, ago, D, store, register, go, replace, toPath, afterLogin, route, views, router, chrome, sheets,
  setBadges, current: () => current, openSheet, closeSheet, toast, icon, iconPath: n => P[n] || P.info, initials, motion });

LLD.boot = () => {
  if (booted) return;
  booted = true;
  document.addEventListener('click', e => { const a = e.target.closest('[data-go]'); if (a) { e.preventDefault(); go(a.dataset.go); } });
  document.addEventListener('click', onLink);
  route();
};

export { LLD_DATA as data, store, router };
export default LLD;
