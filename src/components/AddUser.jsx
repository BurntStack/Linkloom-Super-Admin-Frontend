/* Add a creator or brand with their full onboarding (Super admin), in a wide sheet, one step at a time:
   creator  Account → Profile → Platforms → Packages and payout → Review
   brand    Account → Company → Online → Review
   One call: POST /v1/admin/users/ { accountType, fullName, brandName?, email, phone?, sendInvite, password?, reason, note,
   profile } where profile has the fields the apps save during onboarding (PATCH /v1/creators/me/, /v1/brands/me/).
   Money is sent in paise. The draft survives closing the sheet until the account is added or "Start over" is pressed.
   Classes are .au-*. */
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import L from '../lib/core.js';
import { mo } from '../lib/mo.js';
import { api, str } from '../lib/admin.js';
import { toCategory } from '../lib/model.js';
import { errText, useLoad } from './Admin.jsx';
import { LogLine } from './Confirm.jsx';
import Icon from './Icon.jsx';
import Lq from './Lq.jsx';

const STEPS = { creator: ['Account', 'Profile', 'Platforms', 'Packages and payout', 'Review'], brand: ['Account', 'Company', 'Online', 'Review'] };
const LANGS = ['Telugu', 'Hindi', 'English', 'Tamil', 'Kannada', 'Malayalam', 'Marathi', 'Bengali', 'Gujarati', 'Punjabi', 'Urdu', 'Odia'];
const GENDERS = [['', 'Choose'], ['female', 'Female'], ['male', 'Male'], ['non_binary', 'Non-binary'], ['other', 'Other'], ['prefer_not_to_say', 'Prefer not to say']];
const INDUSTRIES = ['Fashion and apparel', 'Beauty and personal care', 'Food and beverage', 'Restaurants and cafes', 'Health and fitness', 'Technology', 'Education', 'Travel and hospitality', 'Real estate', 'Finance', 'Automotive', 'Home and lifestyle', 'Entertainment and media', 'Retail and e-commerce', 'Other'];
const REASONS = ['Onboarding a partner', 'Could not sign up on their own', 'Moving from an old account'];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE = /^(\+?91)?[6-9]\d{9}$/;
const UPI = /^[\w.-]{2,}@[a-z][a-z0-9.-]{1,}$/i;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const URLRE = /^https?:\/\/[^\s.]+\.[^\s]{2,}$/i;
const MIN_PW = 8;
/* the backend's limits (same as the creator app) */
const BIO_MAX = 2000, PRICE_MIN = 1000, PRICE_MAX = 100000, DAYS_MAX = 90, PACKAGES_MAX = 10;

const blank = type => ({
  type, access: 'invite', fullName: '', brandName: '', email: '', phone: '', password: '',
  /* creator */
  displayName: '', bio: '', city: '', languages: [], categories: [], dob: '', gender: '',
  primary: 'instagram', igHandle: '', igFollowers: '', igViews: '', igEr: '', ytHandle: '', ytSubs: '', ytViews: '',
  upi: '', packages: [], portfolio: [],
  /* brand */
  legalName: '', industry: '', website: '', about: '', gstin: '', address: '', bCity: '', bInsta: '', linkedin: '',
  reason: '', note: ''
});
let draft = null;                                          // kept between openings of the sheet

/* handles: "@name", "name" or a profile URL -> "name" */
const igName = v => str(v).trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@/, '');
const ytRef = v => { const t = str(v).trim(); if (/^https?:\/\//i.test(t)) { const m = /youtube\.com\/(@[\w.-]+)/i.exec(t); return { url: t, handle: m ? m[1].slice(1) : '' }; } return { url: '', handle: t.replace(/^@/, '') }; };
const int = v => { const n = Number(String(v).replace(/[,\s]/g, '')); return v !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null; };
const dec = v => { const n = Number(String(v).replace(/[%\s]/g, '')); return v !== '' && Number.isFinite(n) && n >= 0 ? n : null; };
const ageOf = d => { const t = Date.parse(d); if (!Number.isFinite(t)) return null; const b = new Date(t), n = new Date(); let a = n.getFullYear() - b.getFullYear(); if (n < new Date(n.getFullYear(), b.getMonth(), b.getDate())) a--; return a; };
/* drop empty values so the backend only sees what was filled in */
const clean = o => {
  if (Array.isArray(o)) return o.map(clean).filter(x => x != null && !(typeof x === 'object' && !Array.isArray(x) && !Object.keys(x).length));
  if (o && typeof o === 'object') { const out = {}; for (const [k, v] of Object.entries(o)) { const c = clean(v); if (c == null || c === '' || (Array.isArray(c) && !c.length) || (typeof c === 'object' && !Array.isArray(c) && !Object.keys(c).length)) continue; out[k] = c; } return out; }
  return typeof o === 'string' ? o.trim() : o;
};

/* ---------- checks, one step at a time: { field: message } ---------- */
function check(f, step) {
  const e = {}, isB = f.type === 'brand', name = STEPS[f.type][step];
  if (name === 'Account') {
    if (isB && !f.brandName.trim()) e.brandName = 'Enter the brand name.';
    if (!f.fullName.trim()) e.fullName = isB ? 'Enter the contact person\'s name.' : 'Enter their full name.';
    if (!EMAIL.test(f.email.trim())) e.email = 'Enter a valid email address.';
    if (f.phone.trim() && !PHONE.test(f.phone.replace(/[\s-]/g, ''))) e.phone = 'Enter a 10-digit Indian mobile number, or leave it empty.';
    if (f.access === 'password' && f.password.length < MIN_PW) e.password = `At least ${MIN_PW} characters.`;
  }
  if (name === 'Profile') {
    if (!f.city.trim()) e.city = 'Enter the city they create from.';
    if (f.bio.length > BIO_MAX) e.bio = `Keep the bio to ${BIO_MAX} characters.`;
    if (f.dob) { const a = ageOf(f.dob); if (a == null || a > 100) e.dob = 'Enter a real date of birth.'; else if (a < 18) e.dob = 'Creators must be 18 or older.'; }
    if (!f.languages.length) e.languages = 'Pick at least one language.';
  }
  if (name === 'Platforms') {
    if (f.primary === 'instagram' && !igName(f.igHandle)) e.igHandle = 'Instagram is their main platform: enter the handle.';
    if (f.primary === 'youtube' && !f.ytHandle.trim()) e.ytHandle = 'YouTube is their main platform: enter the channel.';
    for (const k of ['igFollowers', 'igViews', 'ytSubs', 'ytViews']) if (f[k] !== '' && int(f[k]) == null) e[k] = 'Numbers only.';
    if (f.igEr !== '' && (dec(f.igEr) == null || dec(f.igEr) > 100)) e.igEr = 'A percentage from 0 to 100.';
  }
  if (name === 'Packages and payout') {
    if (f.upi.trim() && !UPI.test(f.upi.trim())) e.upi = 'That UPI ID looks incomplete (name@bank).';
    f.packages.forEach((p, i) => {
      if (!p.title.trim()) e['pk' + i + 'title'] = 'Name the package.';
      const pr = dec(p.price);
      if (pr == null || pr <= 0) e['pk' + i + 'price'] = 'Enter a price in rupees.';
      else if (pr < PRICE_MIN || pr > PRICE_MAX) e['pk' + i + 'price'] = 'Between ₹1,000 and ₹1,00,000.';
      if (p.days !== '' && (int(p.days) == null || int(p.days) < 1 || int(p.days) > DAYS_MAX)) e['pk' + i + 'days'] = `From 1 to ${DAYS_MAX} days.`;
    });
    f.portfolio.forEach((p, i) => { if (!URLRE.test(p.url.trim())) e['pf' + i] = 'Enter a full link starting with https://'; });
  }
  if (name === 'Company') {
    if (f.gstin.trim() && !GSTIN.test(f.gstin.trim().toUpperCase())) e.gstin = 'A GSTIN has 15 characters, like 36ABCDE1234F1Z5.';
    if (f.website.trim() && !URLRE.test(f.website.trim())) e.website = 'Enter a full link starting with https://';
    if (f.about.length > 500) e.about = 'Keep it to 500 characters.';
  }
  if (name === 'Online') {
    if (f.linkedin.trim() && !URLRE.test(f.linkedin.trim())) e.linkedin = 'Enter a full link starting with https://';
  }
  if (name === 'Review') {
    if (!f.reason) e.reason = 'Choose a reason. It goes into the audit log.';
    else if (f.reason === 'Other' && f.note.trim().length < 8) e.note = 'Add a short note (8 characters or more).';
  }
  return e;
}

/* ---------- the request ---------- */
function bodyOf(f, withProfile = true) {
  const isB = f.type === 'brand', phone = f.phone.replace(/[\s-]/g, ''), email = f.email.trim().toLowerCase();
  const yt = ytRef(f.ytHandle);
  const profile = isB ? {
    name: f.brandName, contactName: f.fullName, email, legalName: f.legalName, industry: f.industry, website: f.website,
    about: f.about, gstin: f.gstin.toUpperCase(), stateCode: GSTIN.test(f.gstin.trim().toUpperCase()) ? f.gstin.trim().slice(0, 2) : '',
    billingAddress: f.address, city: f.bCity, instagram: igName(f.bInsta), linkedin: f.linkedin
  } : {
    displayName: f.displayName || f.fullName, bio: f.bio, location: f.city, languages: f.languages, categories: f.categories,
    dob: f.dob, gender: f.gender, primaryPlatform: f.primary,
    instagram: { handle: igName(f.igHandle), followersCount: int(f.igFollowers), avgViews: int(f.igViews), engagementRate: dec(f.igEr) },
    youtube: { handle: yt.handle, url: yt.url, followersCount: int(f.ytSubs), avgViews: int(f.ytViews) },
    upiId: f.upi,
    packages: f.packages.map(p => ({ title: p.title, platform: p.platform, deliverables: p.deliverables, price: Math.round((dec(p.price) || 0) * 100), deliveryDays: int(p.days), active: true })),
    portfolio: f.portfolio.map(p => ({ url: p.url, title: p.title }))
  };
  const reason = f.reason === 'Other' ? f.note.trim() : f.reason + (f.note.trim() ? ': ' + f.note.trim() : '');
  return clean({
    accountType: f.type, fullName: f.fullName, ...(isB ? { brandName: f.brandName } : {}), email, phone,
    sendInvite: f.access === 'invite', ...(f.access === 'password' ? { password: f.password } : {}),
    reason, note: f.note, ...(withProfile ? { profile } : {})
  });
}
/* which step a backend field error belongs to */
const STEP_OF = { fullName: 'Account', brandName: 'Account', email: 'Account', phone: 'Account', password: 'Account',
  bio: 'Profile', displayName: 'Profile', location: 'Profile', languages: 'Profile', categories: 'Profile', dob: 'Profile', gender: 'Profile',
  instagram: 'Platforms', youtube: 'Platforms', primaryPlatform: 'Platforms', upiId: 'Packages and payout', packages: 'Packages and payout', portfolio: 'Packages and payout',
  legalName: 'Company', industry: 'Company', website: 'Company', about: 'Company', gstin: 'Company', billingAddress: 'Company', city: 'Company', linkedin: 'Online' };
const FIELD_OF = { location: 'city', upiId: 'upi', billingAddress: 'address', primaryPlatform: 'primary', instagram: 'igHandle', youtube: 'ytHandle' };
/* backend details, flat ("profile.bio") or nested ({ profile: { bio: [...] } }) -> [[key, message]] */
const flatDetails = (d, pre = '') => Object.entries(d || {}).flatMap(([k, v]) => {
  if (Array.isArray(v) && v.some(x => x && typeof x === 'object')) return v.flatMap((x, i) => (x && typeof x === 'object' ? flatDetails(x, `${pre}${k}.${i}.`) : x ? [[`${pre}${k}.${i}`, String(x)]] : []));
  if (v && typeof v === 'object' && !Array.isArray(v)) return flatDetails(v, pre + k + '.');
  return [[pre + k, [].concat(v).join(' ')]];
});

/* ---------- the sheet ---------- */
function AddUser({ type, close, after }) {
  if (!draft || (draft.type !== type && !draft.touched)) draft = blank(type);
  const [f, setF] = useState(draft);
  const [step, setStep] = useState(draft.step || 0);
  const [errs, setErrs] = useState({});
  const [top, setTop] = useState('');                       // the backend's message for the whole form
  const [busy, setBusy] = useState(false);
  const [noProfile, setNoProfile] = useState(false);       // the backend refused the profile block
  const body = useRef(null);
  const cats = useLoad(() => api.allCategories().then(p => p.rows.map(toCategory).filter(c => c.name)).catch(() => []), []);
  const steps = STEPS[f.type], name = steps[step], last = step === steps.length - 1, isB = f.type === 'brand';
  useEffect(() => { draft = { ...f, step, touched: true }; }, [f, step]);

  const set = (k, v) => { setF(s => ({ ...s, [k]: typeof v === 'function' ? v(s[k]) : v })); setErrs(e => (e[k] ? { ...e, [k]: '' } : e)); setTop(''); };
  const scrollTop = () => { const sb = body.current && body.current.closest('.sheet-b'); if (sb) sb.scrollTop = 0; };
  const goTo = i => { flushSync(() => { setStep(i); setErrs({}); setTop(''); }); scrollTop(); const h = body.current && body.current.querySelector('.au-step-h'); h && h.focus({ preventScroll: true }); };
  const showErrs = e => { flushSync(() => setErrs(e)); const el = body.current && body.current.querySelector('.is-err input, .is-err textarea, .is-err select, .is-err button'); if (el) { el.focus(); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } };
  const next = () => { const e = check(f, step); if (Object.keys(e).length) { showErrs(e); return; } goTo(step + 1); };
  const switchType = t => { if (t === f.type) return; const keep = { email: f.email, phone: f.phone, fullName: f.fullName, access: f.access, password: f.password }; flushSync(() => { setF({ ...blank(t), ...keep }); setStep(0); setErrs({}); }); };
  const startOver = () => { draft = null; flushSync(() => { setF(blank(f.type)); setStep(0); setErrs({}); setTop(''); setNoProfile(false); }); scrollTop(); };

  const submit = async (withProfile = true) => {
    for (let i = 0; i < steps.length; i++) { const e = check(f, i); if (Object.keys(e).length) { if (i !== step) goTo(i); showErrs(e); return; } }
    flushSync(() => { setBusy(true); setTop(''); });
    try {
      const res = await api.createUser(bodyOf(f, withProfile));
      draft = null;
      close();
      L.toast(f.access === 'invite' ? `Account added · Invite sent to ${f.email.trim().toLowerCase()}` : 'Account added · Logged to audit', 'check');
      const id = str(res && (res.profileId || res.creatorId || res.brandId || (res.profile && res.profile.id)));
      after(f.type);
      if (id) L.go(`/${f.type}/${encodeURIComponent(id)}`);
    } catch (er) {
      flushSync(() => setBusy(false));
      if (er && (er.status === 404 || er.status === 405)) { setTop('The backend cannot add accounts yet. Ask the backend team to add POST /v1/admin/users/ (see docs/BACKEND-REQUIREMENTS.md).'); return; }
      const d = flatDetails(er && er.details);
      if (withProfile && d.some(([k, m]) => /^profile$/.test(k) && /unknown|read-only/i.test(m))) { setNoProfile(true); return; }
      if (er && er.status === 409) { goTo(0); showErrs({ email: er.message || 'This email or phone is already used by another account.' }); return; }
      if (d.length) {
        const e = {}; let first = -1;
        for (const [k, m] of d) {
          const parts = k.replace(/^profile\./, '').split('.'), key = parts[0], s = STEP_OF[key];
          /* one package or link: packages.<i>.<field> -> that card's field */
          const fk = key === 'packages' && /^\d+$/.test(parts[1] || '') ? 'pk' + parts[1] + ({ deliveryDays: 'days' }[parts[2]] || parts[2] || 'title')
            : key === 'portfolio' && /^\d+$/.test(parts[1] || '') ? 'pf' + parts[1]
            : FIELD_OF[key] || (isB && key === 'city' ? 'bCity' : isB && key === 'instagram' ? 'bInsta' : isB && key === 'name' ? 'brandName' : key);
          e[fk] = m; const i = steps.indexOf(s); if (i >= 0 && (first < 0 || i < first)) first = i;
        }
        if (first >= 0 && first !== step) goTo(first);
        showErrs(e); setTop(er.message || 'Some details need fixing.');
        return;
      }
      setTop(errText(er)); mo('shake', body.current && body.current.querySelector('.au-top'));
    }
  };

  /* ---------- fields ---------- */
  const F = (k, label, input, { opt, hint } = {}) => (
    <div className={'field' + (errs[k] ? ' is-err' : '')} key={k}><label htmlFor={'au-' + k}>{label}{opt ? <span className="adm-opt">Optional</span> : null}</label>
      {input}{errs[k] ? <p className="err" id={'au-' + k + '-e'}>{errs[k]}</p> : hint ? <p className="au-hint">{hint}</p> : null}</div>
  );
  const T = (k, label, props = {}, o) => F(k, label, <input className="input" id={'au-' + k} value={f[k]} onChange={e => set(k, e.target.value)} aria-invalid={errs[k] ? 'true' : undefined} {...props} />, o);
  const A = (k, label, max, o) => F(k, label, <><textarea className="textarea au-ta" id={'au-' + k} rows={4} maxLength={max + 50} value={f[k]} onChange={e => set(k, e.target.value)} aria-invalid={errs[k] ? 'true' : undefined} /><span className={'au-count num' + (f[k].length > max ? ' is-over' : '')}>{`${f[k].length} / ${max}`}</span></>, o);
  const S = (k, label, opts, o) => F(k, label, <select className="select" id={'au-' + k} value={f[k]} onChange={e => set(k, e.target.value)}>{opts.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>, o);
  const R = (k, legend, opts) => (
    <fieldset className={'adm-fs' + (errs[k] ? ' is-err' : '')}><legend className="t-label">{legend}</legend>
      <div className="adm-reasons" role="radiogroup">{opts.map(([v, t]) => <label className="adm-r" key={v}><input type="radio" name={'au-' + k} value={v} checked={f[k] === v} onChange={() => (k === 'type' ? switchType(v) : set(k, v))} /><span>{t}</span></label>)}</div>
      {errs[k] ? <p className="err">{errs[k]}</p> : null}</fieldset>
  );
  const Chips = (k, legend, opts, o = {}) => (
    <fieldset className={'adm-fs' + (errs[k] ? ' is-err' : '')}><legend className="t-label">{legend}{o.opt ? <span className="adm-opt">Optional</span> : null}</legend>
      <div className="chips au-chips">{opts.map(v => { const on = f[k].includes(v); return <button className="chip" type="button" key={v} aria-pressed={on} onClick={() => set(k, xs => (on ? xs.filter(x => x !== v) : [...xs, v]))}>{on ? <Icon n="check" /> : null}{v}</button>; })}</div>
      {errs[k] ? <p className="err">{errs[k]}</p> : o.hint ? <p className="au-hint">{o.hint}</p> : null}</fieldset>
  );
  const num = { inputMode: 'numeric', autoComplete: 'off' };
  const listSet = (k, i, field, v) => { set(k, xs => xs.map((x, j) => (j === i ? { ...x, [field]: v } : x))); setErrs(e => ({ ...e, [(k === 'packages' ? 'pk' : 'pf') + i + (k === 'packages' ? field : '')]: '' })); };

  const stepBody = () => {
    if (name === 'Account') return <>
      {R('type', 'Account type', [['creator', 'Creator'], ['brand', 'Brand']])}
      {isB ? T('brandName', 'Brand name', { autoComplete: 'organization', maxLength: 120 }) : null}
      <div className="au-2">{T('fullName', isB ? 'Contact person' : 'Full name', { autoComplete: 'off', maxLength: 120 })}
        {T('phone', 'Mobile number', { type: 'tel', inputMode: 'tel', autoComplete: 'off', maxLength: 16, placeholder: '98765 43210' }, { opt: true })}</div>
      {T('email', isB ? 'Work email' : 'Email', { type: 'email', autoComplete: 'off', spellCheck: false, maxLength: 254 })}
      {R('access', 'How they sign in', [['invite', 'Email them a link to set a password'], ['password', 'Set a temporary password']])}
      {f.access === 'password' ? T('password', 'Temporary password', { type: 'password', autoComplete: 'new-password', maxLength: 128 },
        { hint: `At least ${MIN_PW} characters. Share it with them yourself; Linkloom does not send it. They must change it at their first sign-in.` }) : null}
    </>;
    if (name === 'Profile') return <>
      <div className="au-2">{T('displayName', 'Display name', { maxLength: 80, placeholder: f.fullName || 'Shown on their profile' }, { opt: true, hint: 'Leave empty to use their full name.' })}
        {T('city', 'City', { maxLength: 80, placeholder: 'Hyderabad' })}</div>
      {A('bio', 'Bio', BIO_MAX, { opt: true })}
      {Chips('languages', 'Languages they create in', LANGS)}
      {Chips('categories', 'Categories', (cats.data || []).map(c => c.name), { opt: true, hint: cats.loading ? 'Loading categories…' : !(cats.data || []).length ? 'No categories to pick from yet.' : 'Brands find creators by these.' })}
      <div className="au-2">{T('dob', 'Date of birth', { type: 'date', max: new Date(Date.now() - 18 * 365.25 * 864e5).toISOString().slice(0, 10) }, { opt: true, hint: 'Creators must be 18 or older.' })}
        {S('gender', 'Gender', GENDERS, { opt: true })}</div>
    </>;
    if (name === 'Platforms') return <>
      {R('primary', 'Main platform', [['instagram', 'Instagram'], ['youtube', 'YouTube']])}
      <section className="au-card"><h3 className="au-card-h"><Icon n="ig" />Instagram{f.primary === 'instagram' ? <span className="pill pill-paper au-main">Main</span> : null}</h3>
        {T('igHandle', 'Handle', { placeholder: '@handle or profile link', autoComplete: 'off', spellCheck: false, maxLength: 120 }, { opt: f.primary !== 'instagram' })}
        <div className="au-3">{T('igFollowers', 'Followers', { ...num, placeholder: '12500' }, { opt: true })}{T('igViews', 'Average views', { ...num, placeholder: '4000' }, { opt: true })}{T('igEr', 'Engagement %', { inputMode: 'decimal', placeholder: '4.2' }, { opt: true })}</div></section>
      <section className="au-card"><h3 className="au-card-h"><Icon n="yt" />YouTube{f.primary === 'youtube' ? <span className="pill pill-paper au-main">Main</span> : null}</h3>
        {T('ytHandle', 'Channel', { placeholder: '@channel or channel link', autoComplete: 'off', spellCheck: false, maxLength: 200 }, { opt: f.primary !== 'youtube' })}
        <div className="au-2">{T('ytSubs', 'Subscribers', { ...num, placeholder: '8000' }, { opt: true })}{T('ytViews', 'Average views', { ...num, placeholder: '2500' }, { opt: true })}</div></section>
      <p className="au-hint">Numbers are what the creator reports. The verification desk checks them later.</p>
    </>;
    if (name === 'Packages and payout') return <>
      {T('upi', 'UPI ID for payouts', { placeholder: 'name@okbank', autoComplete: 'off', spellCheck: false, maxLength: 80 }, { opt: true, hint: 'Payouts go here once their KYC is verified.' })}
      <div className="au-list-h"><h3 className="t-h3">Packages</h3>{f.packages.length < PACKAGES_MAX ? <button className="btn-q" type="button" onClick={() => set('packages', xs => [...xs, { title: '', platform: f.primary, deliverables: '', price: '', days: '' }])}><Icon n="plus" />Add a package</button> : <span className="au-hint">{`Up to ${PACKAGES_MAX} packages`}</span>}</div>
      {f.packages.length ? f.packages.map((p, i) => (
        <section className="au-card" key={i}><div className="au-card-x"><b>{`Package ${i + 1}`}</b><button className="btn-q" type="button" onClick={() => set('packages', xs => xs.filter((_, j) => j !== i))}><Icon n="trash" />Remove</button></div>
          <div className="au-2">
            {F('pk' + i + 'title', 'Name', <input className="input" id={'au-pk' + i + 'title'} value={p.title} placeholder="1 Reel + 2 Stories" maxLength={80} onChange={e => listSet('packages', i, 'title', e.target.value)} />)}
            {F('pk' + i + 'platform', 'Platform', <select className="select" id={'au-pk' + i + 'platform'} value={p.platform} onChange={e => listSet('packages', i, 'platform', e.target.value)}><option value="instagram">Instagram</option><option value="youtube">YouTube</option></select>)}
          </div>
          {F('pk' + i + 'deliverables', 'What they deliver', <input className="input" id={'au-pk' + i + 'deliverables'} value={p.deliverables} placeholder="A 30-second reel and two stories with a link" maxLength={200} onChange={e => listSet('packages', i, 'deliverables', e.target.value)} />, { opt: true, hint: 'Leave empty to use the package name.' })}
          <div className="au-2">
            {F('pk' + i + 'price', 'Price (₹)', <input className="input num" id={'au-pk' + i + 'price'} value={p.price} inputMode="decimal" placeholder="5000" onChange={e => listSet('packages', i, 'price', e.target.value)} />, { hint: '₹1,000 to ₹1,00,000' })}
            {F('pk' + i + 'days', 'Delivery days', <input className="input num" id={'au-pk' + i + 'days'} value={p.days} inputMode="numeric" placeholder="7" onChange={e => listSet('packages', i, 'days', e.target.value)} />, { opt: true, hint: `1 to ${DAYS_MAX}` })}
          </div></section>))
        : <p className="muted au-empty">No packages yet. Brands see these as the creator's starting prices; they can add them later in the app.</p>}
      <div className="au-list-h"><h3 className="t-h3">Portfolio links</h3><button className="btn-q" type="button" onClick={() => set('portfolio', xs => [...xs, { url: '', title: '' }])}><Icon n="plus" />Add a link</button></div>
      {f.portfolio.length ? f.portfolio.map((p, i) => (
        <div className="au-pf" key={i}>
          {F('pf' + i, 'Link', <input className="input" id={'au-pf' + i} value={p.url} placeholder="https://…" spellCheck={false} onChange={e => listSet('portfolio', i, 'url', e.target.value)} />)}
          {F('pf' + i + 't', 'Title', <input className="input" id={'au-pf' + i + 't'} value={p.title} placeholder="Diwali campaign" maxLength={80} onChange={e => listSet('portfolio', i, 'title', e.target.value)} />, { opt: true })}
          <button className="ibtn au-pf-x" type="button" aria-label={`Remove link ${i + 1}`} onClick={() => set('portfolio', xs => xs.filter((_, j) => j !== i))}><Icon n="close" /></button>
        </div>)) : <p className="muted au-empty">No links yet: past work, a media kit, a showreel.</p>}
    </>;
    if (name === 'Company') return <>
      <div className="au-2">{T('legalName', 'Legal name', { maxLength: 160, placeholder: 'As on the GST certificate' }, { opt: true })}
        {S('industry', 'Industry', [['', 'Choose'], ...INDUSTRIES.map(x => [x, x])], { opt: true })}</div>
      <div className="au-2">{T('gstin', 'GSTIN', { maxLength: 15, autoComplete: 'off', spellCheck: false, placeholder: '36ABCDE1234F1Z5', style: { textTransform: 'uppercase' } }, { opt: true, hint: 'The business check stays with the verification desk.' })}
        {T('bCity', 'City', { maxLength: 80, placeholder: 'Hyderabad' }, { opt: true })}</div>
      {T('website', 'Website', { type: 'url', placeholder: 'https://', spellCheck: false, maxLength: 200 }, { opt: true })}
      {A('about', 'About the brand', 500, { opt: true })}
      {F('address', 'Billing address', <textarea className="textarea au-ta" id="au-address" rows={3} maxLength={300} value={f.address} onChange={e => set('address', e.target.value)} />, { opt: true })}
    </>;
    if (name === 'Online') return <>
      {T('bInsta', 'Instagram', { placeholder: '@brand or profile link', autoComplete: 'off', spellCheck: false, maxLength: 120 }, { opt: true })}
      {T('linkedin', 'LinkedIn', { type: 'url', placeholder: 'https://www.linkedin.com/company/…', spellCheck: false, maxLength: 200 }, { opt: true })}
      <p className="au-hint">They can add a logo and more links from the brand app.</p>
    </>;
    return <Review f={f} goTo={goTo} errs={errs} set={set} />;
  };

  return (
    <div className="au" ref={body}>
      <ol className="au-prog" aria-label="Steps">{steps.map((s, i) => (
        <li key={s} className={i < step ? 'is-done' : i === step ? 'is-on' : ''} aria-current={i === step ? 'step' : undefined}>
          <button type="button" disabled={i > step} onClick={() => i < step && goTo(i)}><span className="au-prog-n num">{i < step ? <Icon n="check" /> : i + 1}</span><span className="au-prog-t">{s}</span></button></li>))}</ol>
      <form className="au-form" noValidate onSubmit={e => { e.preventDefault(); if (last) submit(); else next(); }}>
        <div className="au-step-h" tabIndex={-1}><p className="t-eyebrow">{`Step ${step + 1} of ${steps.length}`}</p><h2 className="t-h3">{name === 'Review' ? 'Check and add' : name}</h2></div>
        {stepBody()}
        {noProfile ? <div className="au-top au-warn" role="alert"><Icon n="info" /><div><p>The backend does not take onboarding details with a new account yet, so only the account would be created. They would fill in the rest themselves in the app.</p>
          <p className="au-warn-a"><Lq type="button" className="lq-s lq-sm" onClick={() => { setNoProfile(false); submit(false); }} disabled={busy}>Add the account without them</Lq></p></div></div> : null}
        {top ? <p className="au-top err" role="alert">{top}</p> : null}
        <div className="au-nav">
          {step > 0 ? <button className="btn-q" type="button" onClick={() => goTo(step - 1)}><Icon n="back" />Back</button> : <button className="btn-q" type="button" onClick={() => close()}>Cancel</button>}
          <span className="au-nav-r">{step === 0 && (f.fullName || f.email || f.brandName) ? <button className="btn-q au-reset" type="button" onClick={startOver}>Start over</button> : null}
            <Lq type="submit" className="lq-p" disabled={busy}>{busy ? 'Adding…' : last ? 'Add account' : <>Next: {steps[step + 1]}<Icon n="arrow" className="ic" /></>}</Lq></span>
        </div>
      </form>
    </div>
  );
}

/* ---------- review: everything at a glance, each block editable ---------- */
function Review({ f, goTo, errs, set }) {
  const isB = f.type === 'brand', steps = STEPS[f.type];
  const yt = ytRef(f.ytHandle), n = v => (int(v) != null ? L.compact(int(v)) : '');
  const blocks = isB ? [
    ['Account', [['Brand', f.brandName], ['Contact', f.fullName], ['Email', f.email], ['Mobile', f.phone], ['Sign-in', f.access === 'invite' ? 'Invite link by email' : 'Temporary password']]],
    ['Company', [['Legal name', f.legalName], ['Industry', f.industry], ['GSTIN', f.gstin.toUpperCase()], ['City', f.bCity], ['Website', f.website], ['About', f.about], ['Billing address', f.address]]],
    ['Online', [['Instagram', igName(f.bInsta) && '@' + igName(f.bInsta)], ['LinkedIn', f.linkedin]]]
  ] : [
    ['Account', [['Name', f.fullName], ['Email', f.email], ['Mobile', f.phone], ['Sign-in', f.access === 'invite' ? 'Invite link by email' : 'Temporary password']]],
    ['Profile', [['Display name', f.displayName || f.fullName], ['City', f.city], ['Languages', f.languages.join(', ')], ['Categories', f.categories.join(', ')], ['Date of birth', f.dob && `${L.fmtDate(f.dob, { year: true })} (${ageOf(f.dob)})`], ['Gender', f.gender ? (GENDERS.find(g => g[0] === f.gender) || ['', ''])[1] : ''], ['Bio', f.bio]]],
    ['Platforms', [['Main', f.primary === 'youtube' ? 'YouTube' : 'Instagram'],
      ['Instagram', igName(f.igHandle) && ['@' + igName(f.igHandle), n(f.igFollowers) && n(f.igFollowers) + ' followers', n(f.igViews) && n(f.igViews) + ' avg views', dec(f.igEr) != null && dec(f.igEr) + '% ER'].filter(Boolean).join(' · ')],
      ['YouTube', f.ytHandle.trim() && [yt.handle ? '@' + yt.handle : yt.url, n(f.ytSubs) && n(f.ytSubs) + ' subscribers', n(f.ytViews) && n(f.ytViews) + ' avg views'].filter(Boolean).join(' · ')]]],
    ['Packages and payout', [['UPI ID', f.upi], ...f.packages.map((p, i) => [`Package ${i + 1}`, [p.title, p.platform === 'youtube' ? 'YouTube' : 'Instagram', dec(p.price) != null && L.inr(Math.round(dec(p.price) * 100)), int(p.days) && `${int(p.days)} days`].filter(Boolean).join(' · ')]),
      ['Portfolio', f.portfolio.map(p => p.title || p.url).join(', ')]]]
  ];
  return <>
    {blocks.map(([title, rows]) => (
      <section className="au-rev" key={title}><div className="au-rev-h"><h3 className="t-label">{title}</h3><button className="btn-q" type="button" onClick={() => goTo(steps.indexOf(title))}><Icon n="edit" />Edit</button></div>
        <dl className="au-kv">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ? v : <span className="muted">—</span>}</dd></div>)}</dl></section>))}
    <p className="au-hint">{isB ? 'The business check (GST, PAN) still happens on the verification desk.' : 'Their KYC is not done for them: they verify their ID in the app like anyone else.'}</p>
    <fieldset className={'adm-fs' + (errs.reason ? ' is-err' : '')}><legend className="t-label">Reason for the audit log</legend>
      <div className="adm-reasons" role="radiogroup">{[...REASONS, 'Other'].map(r => <label className="adm-r" key={r}><input type="radio" name="au-reason" value={r} checked={f.reason === r} onChange={() => set('reason', r)} /><span>{r}</span></label>)}</div>
      {errs.reason ? <p className="err">{errs.reason}</p> : null}</fieldset>
    <div className={'field' + (errs.note ? ' is-err' : '')}><label htmlFor="au-note">Note for the log <span className="adm-opt">{f.reason === 'Other' ? 'Required' : 'Optional'}</span></label>
      <textarea className="textarea" id="au-note" rows={3} maxLength={280} value={f.note} placeholder="Who asked for this account and why" onChange={e => set('note', e.target.value)} />
      {errs.note ? <p className="err">{errs.note}</p> : null}</div>
    <LogLine />
  </>;
}

export const addUser = (type, after) => L.openSheet({ title: 'Add a creator or brand', wide: true, body: o => <AddUser type={type} close={o.close} after={after} /> });
