/* Client for the Linkloom API (the same backend the website uses), admin surface under /v1/admin/.
   Every response is the envelope { success, data, error, meta }; lists page with ?limit=&cursor= and meta.nextCursor.
   The browser calls it through a same-origin proxy at /api (see vite.config.js and vercel.json), because the API does
   not send CORS headers. VITE_API_BASE changes that (see .env.example).
   Signing in uses the admin endpoints (password, then authenticator code); only accounts whose role is "admin" get in.
   Tokens live in sessionStorage, so closing the tab signs the admin out. */
const BASE = (import.meta.env.VITE_API_BASE || '/api').replace(/\/+$/, '');
const KEY = 'll-admin-api';
/* the server sleeps when idle and can take a while to wake; every call gives up after this long */
export const TIMEOUT = Number(import.meta.env.VITE_API_TIMEOUT_MS) || 45000;

export class ApiError extends Error {
  constructor(status, message, code = '', details = null) {
    super(message);
    this.name = 'ApiError'; this.status = status; this.code = code; this.details = details;
  }
}

/* ---------- tokens ---------- */
const readAuth = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { return null; } };
const writeAuth = a => { try { a ? sessionStorage.setItem(KEY, JSON.stringify(a)) : sessionStorage.removeItem(KEY); } catch (e) {} };
export const auth = () => readAuth();
export const signedInLive = () => { const a = readAuth(); return !!(a && a.access && a.user && a.user.role === 'admin'); };
export const clearAuth = () => writeAuth(null);

/* ---------- requests ---------- */
async function raw(path, { method = 'GET', body, query, signal, token, headers: extra, blob = false } = {}) {
  const url = new URL(BASE + path, location.href);
  if (query) for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
  const headers = { Accept: blob ? 'text/csv, application/json;q=0.9, */*;q=0.8' : 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (extra) Object.assign(headers, extra);
  /* our own timeout, chained to the caller's signal */
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), TIMEOUT);
  const onAbort = () => ctl.abort();
  if (signal) { if (signal.aborted) ctl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  try {
    let res;
    try { res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal }); }
    catch (e) {
      if (signal && signal.aborted) throw e;
      if (ctl.signal.aborted) throw new ApiError(0, 'The Linkloom API took too long to answer. It may be waking up; try again.', 'TIMEOUT');
      throw new ApiError(0, 'Could not reach the Linkloom API.', 'NETWORK');
    }
    if (res.status === 204) return { res, body: null };
    const type = res.headers.get('content-type') || '';
    if (blob && res.ok && !type.includes('application/json')) return { res, body: null, blob: await res.blob() };
    return { res, body: await res.json().catch(() => null) };
  } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); }
}
const fail = (res, body) => {
  const err = body && body.error;
  return new ApiError(res.status, (err && err.message) || 'The Linkloom API did not answer as expected.', (err && err.code) || '', (err && err.details) || null);
};

/* one refresh at a time; a second caller waits for the first */
let refreshing = null;
function refresh() {
  if (refreshing) return refreshing;
  const a = readAuth();
  if (!a || !a.refresh) return Promise.resolve(false);
  refreshing = raw('/v1/auth/token/refresh/', { method: 'POST', body: { refresh: a.refresh } })
    .then(({ res, body }) => {
      const d = body && body.data;
      if (!res.ok || !d || !d.access) { if (res.status === 400 || res.status === 401) writeAuth(null); return false; }
      writeAuth({ ...a, access: d.access, refresh: d.refresh || a.refresh, user: { ...a.user, ...(d.user || {}) } });
      return true;
    }, () => false)
    .finally(() => { refreshing = null; });
  return refreshing;
}

/* the session is over: f('expired') when the token could not be refreshed, f('suspended') when an admin suspended
   this account (403 ACCOUNT_SUSPENDED; the backend has already invalidated its tokens) */
let onExpired = null;
export const whenSessionEnds = f => { onExpired = f; };
const ended = why => { writeAuth(null); onExpired && onExpired(why); };

/* options.auth: send the admin's token (default true when signed in) */
async function call(path, o = {}) {
  const useAuth = o.auth !== false && !!readAuth();
  let r = await raw(path, { ...o, token: useAuth ? readAuth().access : null });
  if (r.res.status === 401 && useAuth) {
    if (await refresh()) r = await raw(path, { ...o, token: readAuth().access });
    else ended('expired');
  }
  if (r.res.status === 403 && useAuth && r.body && r.body.error && r.body.error.code === 'ACCOUNT_SUSPENDED') ended('suspended');
  if (r.res.status === 403 && useAuth && r.body && r.body.error && r.body.error.code === 'PASSWORD_CHANGE_REQUIRED' && onMustChange) onMustChange();
  return r;
}
/* the signed-in account must replace a temporary password before anything else works */
let onMustChange = null;
export const whenPasswordMustChange = f => { onMustChange = f; };
/* The backend refuses fields it does not know (400 VALIDATION_ERROR, "Unknown or read-only field"). The guide is not
   always exact about bodies, so drop just those fields and try once more. */
const unknownFields = body => {
  const d = body && body.error && body.error.code === 'VALIDATION_ERROR' && body.error.details;
  if (!d || typeof d !== 'object') return null;
  const keys = Object.keys(d).filter(k => [].concat(d[k]).some(m => /unknown or read-only field/i.test(String(m))));
  return keys.length && keys.length === Object.keys(d).length ? keys : null;
};
export async function request(path, o = {}) {
  let { res, body } = await call(path, o);
  const drop = !o.strict && res.status === 400 && o.body && typeof o.body === 'object' && unknownFields(body);
  if (drop) {
    const trimmed = Object.fromEntries(Object.entries(o.body).filter(([k]) => !drop.includes(k)));
    ({ res, body } = await call(path, { ...o, body: trimmed }));
  }
  /* a list filter the backend does not know (it refuses unknown query fields): ask again without it; screens that
     need the filter apply it themselves. limit and cursor are never dropped, so paging errors still show. */
  const qdrop = res.status === 400 && o.query && o.body === undefined && unknownFields(body);
  if (qdrop && qdrop.every(k => k in o.query && k !== 'limit' && k !== 'cursor')) {
    const q = Object.fromEntries(Object.entries(o.query).filter(([k]) => !qdrop.includes(k)));
    ({ res, body } = await call(path, { ...o, query: q }));
  }
  if (res.status === 204) return { data: null, meta: null };
  if (!res.ok || !body || body.success === false) throw fail(res, body);
  return { data: body.data, meta: body.meta || null };
}

export const get = async (path, o) => (await request(path, o)).data;
export const post = async (path, body = {}, o = {}) => (await request(path, { ...o, method: 'POST', body })).data;
export const put = async (path, body = {}, o = {}) => (await request(path, { ...o, method: 'PUT', body })).data;
export const patch = async (path, body = {}, o = {}) => (await request(path, { ...o, method: 'PATCH', body })).data;

/* a fresh Idempotency-Key; keep one per decision so a retried click cannot move money twice */
export const idemKey = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = crypto.getRandomValues(new Uint8Array(1))[0] & 15; return (c === 'x' ? r : (r & 3) | 8).toString(16); }));

/* Paging. The API's own convention is meta.nextCursor, but some lists answer like Django REST pages instead (a total,
   and a next link, page number or offset, sometimes inside data rather than meta). Without reading those, a list
   stopped at its first page ("50 of 60"). A cursor here is the API's cursor string, or the query for the next page. */
const curQuery = cursor => (!cursor ? {} : typeof cursor === 'object' ? cursor : { cursor });
const rowsOf = data => (Array.isArray(data) ? data : Array.isArray(data && data.results) ? data.results : Array.isArray(data && data.items) ? data.items : []);
/* the meta, with the paging fields a wrapped page carries in data ({ count, next, results }) */
const metaOf = (data, meta) => {
  const d = data && !Array.isArray(data) && typeof data === 'object' ? Object.fromEntries(Object.entries(data).filter(([, v]) => v == null || typeof v !== 'object')) : {};
  return { ...d, ...(meta || {}) };
};
const N = v => (v == null || v === '' ? NaN : Number(v));
function nextOf(m, cursor, n, limit) {
  if (m.hasMore === false || !n) return null;
  if (m.nextCursor) return m.nextCursor;
  const link = m.next || (m.links && m.links.next);
  if (typeof link === 'string' && link) {
    if (!/[?/]/.test(link)) return link;   // a bare cursor
    try { const p = Object.fromEntries(new URL(link, location.href).searchParams); delete p.limit; if (Object.keys(p).length) return p; } catch (e) { /* not a link */ }
  }
  const at = curQuery(cursor), total = N(m.total ?? m.count ?? m.totalCount ?? m.totalItems);
  const pages = N(m.totalPages ?? m.pages ?? m.numPages), pageNo = N(m.page ?? m.currentPage ?? at.page);
  if (Number.isFinite(pageNo) || Number.isFinite(pages)) {
    const p = Number.isFinite(pageNo) ? pageNo : 1;
    const more = Number.isFinite(pages) ? p < pages : Number.isFinite(total) ? p * N(m.limit ?? m.pageSize ?? limit) < total : m.hasMore === true;
    return more ? { page: p + 1 } : null;
  }
  /* no cursor sent: the backend refuses ?offset= ("Unknown or read-only field") but its cursors are Django REST cursors,
     and one that holds only an offset ("o=50") reads on from there */
  const seen = skipOf(cursor) + n;
  return (Number.isFinite(total) && seen < total) || m.hasMore === true ? skipCursor(seen) : null;
}
export const skipCursor = n => btoa('o=' + n);
const skipOf = cursor => { try { const x = typeof cursor === 'string' && /^o=(\d+)$/.exec(atob(cursor)); return x ? Number(x[1]) : 0; } catch (e) { return 0; } };

/* One page of a list: { rows, meta, next } (next is the cursor for the page after, or null). */
export async function page(path, { query, cursor, limit = 25, signal } = {}) {
  const { data, meta } = await request(path, { query: { limit, ...query, ...curQuery(cursor) }, signal });
  const rows = rowsOf(data), m = metaOf(data, meta);
  return { rows, meta: m, next: nextOf(m, cursor, rows.length, limit) };
}

/* Every page of a list, up to max items. */
export async function list(path, { query, signal, max = 500, auth: useAuth } = {}) {
  const out = [];
  let cursor = null;
  do {
    const { data, meta } = await request(path, { query: { limit: 50, ...query, ...curQuery(cursor) }, signal, auth: useAuth });
    const rows = rowsOf(data);
    out.push(...rows);
    cursor = nextOf(metaOf(data, meta), cursor, rows.length, 50);
  } while (cursor && out.length < max);
  return out;
}

/* A file export (CSV), saved by the browser. The backend may answer with the file itself, or with JSON that holds
   a link ({ url }) or the CSV text ({ csv }). */
export async function download(path, { query, filename = 'export.csv' } = {}) {
  const { res, body, blob } = await call(path, { query, blob: true });
  if (!res.ok) throw fail(res, body);
  let file = blob;
  if (!file) {
    const d = body && body.data;
    const url = d && (d.url || d.downloadUrl || d.signedUrl);
    if (url) { window.open(url, '_blank', 'noopener'); return; }
    const text = typeof d === 'string' ? d : d && (d.csv || d.content);
    if (!text) throw new ApiError(res.status, 'The export came back empty.');
    file = new Blob([text], { type: 'text/csv' });
  }
  const cd = res.headers.get('content-disposition') || '';
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = m ? decodeURIComponent(m[1]) : filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* ---------- sign-in ---------- */
/* Admins sign in in two steps, on the admin endpoints (never the website's /v1/auth/login/ or Google sign-in, which
   would skip the authenticator step):
   1. adminLogin(email, password)  POST /v1/admin/auth/login/      returns { challengeId, expiresIn }
   2. verifyMfa(mfaToken, code)
                                   POST /v1/admin/auth/mfa/verify/ stores the tokens and returns the user
                                   ({ role: "admin", adminRole: "super_admin" | "trust_safety" | "finance", aal })
   The live backend takes { email, password } -> { mfaRequired, mfaToken, user } and then { mfaToken, code }; it refuses
   the guide's mfaChallengeId and trustDevice field names ("Unknown or read-only field").
   Errors are ApiError with the backend's code (INVALID_CREDENTIALS, MFA_INVALID, ACCOUNT_LOCKED, RATE_LIMITED, ...).
   NOT_ADMIN is raised here when the tokens belong to an account whose role is not "admin"; they are thrown away.
   First sign-in (a new admin, or after a super admin cleared the authenticator): the login answers mfaSetupRequired: true.
   Then mfaSetup(mfaToken) gives { secret, otpauthUrl } to scan, and confirmMfaSetup(mfaToken, code) gives the tokens
   (POST /v1/admin/auth/mfa/setup/ and .../mfa/setup/confirm/). */
export async function adminLogin(email, password) {
  const { res, body } = await raw('/v1/admin/auth/login/', { method: 'POST', body: { email, password } });
  if (!res.ok || !body || body.success === false) throw fail(res, body);
  const d = body.data || {};
  const challengeId = d.mfaChallengeId || d.challengeId || d.mfaToken || '';
  if (!challengeId) throw new ApiError(res.status, 'The Linkloom API did not answer as expected.');
  return { challengeId, expiresIn: Number(d.expiresIn) || 0, setup: d.mfaSetupRequired === true };
}

/* the key for a new authenticator app: { secret, otpauthUrl } */
export async function mfaSetup(mfaToken) {
  const { res, body } = await raw('/v1/admin/auth/mfa/setup/', { method: 'POST', body: { mfaToken } });
  if (!res.ok || !body || body.success === false) throw fail(res, body);
  const d = body.data || {};
  if (!d.otpauthUrl && !d.secret) throw new ApiError(res.status, 'The Linkloom API did not answer as expected.');
  return { secret: String(d.secret || ''), otpauthUrl: String(d.otpauthUrl || '') };
}

export const verifyMfa = (mfaToken, code) => finishSignIn('/v1/admin/auth/mfa/verify/', mfaToken, code);
export const confirmMfaSetup = (mfaToken, code) => finishSignIn('/v1/admin/auth/mfa/setup/confirm/', mfaToken, code);

async function finishSignIn(path, mfaToken, code) {
  const { res, body } = await raw(path, { method: 'POST', body: { mfaToken, code } });
  if (!res.ok || !body || body.success === false) throw fail(res, body);
  const d = body.data || {};
  if (!d.access || !d.user) throw new ApiError(res.status, 'The Linkloom API did not answer as expected.');
  if (d.user.role !== 'admin') {
    raw('/v1/admin/auth/logout/', { method: 'POST', body: { refresh: d.refresh }, token: d.access }).catch(() => {});
    throw new ApiError(403, 'This account is not a Linkloom admin account.', 'NOT_ADMIN');
  }
  writeAuth({ access: d.access, refresh: d.refresh, user: d.user });
  return d.user;
}

export async function logout() {
  const a = readAuth();
  writeAuth(null);
  if (a && a.refresh) await raw('/v1/admin/auth/logout/', { method: 'POST', body: { refresh: a.refresh }, token: a.access }).catch(() => {});
}

/* Money arrives as integer paise, either bare or as { amount, currency }. */
export const paise = v => {
  if (v == null) return null;
  const n = typeof v === 'number' ? v : Number(typeof v === 'object' ? v.amount : v);
  return Number.isFinite(n) ? Math.round(n) : null;
};
