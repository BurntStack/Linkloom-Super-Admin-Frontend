/* Security (#security): the signed-in admin's own account.
   Connected: who you are (GET /v1/auth/me/), change password (POST /v1/auth/password/change/), sign out of this
   device (POST /v1/auth/logout/) and of every device (POST /v1/auth/logout-all/).
   Your sessions: GET /v1/admin/users/<you>/sessions/, revoke with POST .../sessions/revoke/.
   Admin team: GET /v1/admin/team/; a Super admin clears another admin's authenticator with
   POST /v1/admin/team/<adminId>/mfa/reset/ { reason, note } (they set up a new one at their next sign-in).
   Your authenticator: POST /v1/admin/auth/mfa/reset/ { password, code } gives the new key, then
   POST /v1/admin/auth/mfa/reset/confirm/ { code } from the new app.
   #security-password: a temporary password must be changed before anything else works (mustChangePassword). */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import L, { store } from '../lib/core.js';
import { mo } from '../lib/mo.js';
import { get, request, clearAuth } from '../lib/api.js';
import Icon from '../components/Icon.jsx';
import Lq from '../components/Lq.jsx';
import { useLoad, Table, decide, errText } from '../components/Admin.jsx';
import { api, ROLE_NAME, can, whoCan } from '../lib/admin.js';
import { toAdmin } from '../lib/model.js';
import { confirm } from '../components/Confirm.jsx';
import MfaKey from '../components/MfaKey.jsx';
import { signOut } from './Auth.jsx';

const MIN = 8;                                             // the API's own minimum length

function PasswordForm({ close, lead }) {
  const form = useRef(null), cur = useRef(null), nw = useRef(null), rep = useRef(null);
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const clr = k => setErrs(e => (e[k] ? { ...e, [k]: '' } : e));
  const fail = bad => { flushSync(() => { setErrs(bad); setBusy(false); }); const i = form.current.querySelector('.field.is-err input'); i && i.focus(); };
  const submit = async e => {
    e.preventDefault();
    if (busy) return;
    const c = cur.current.value, n = nw.current.value, bad = {};
    if (!c) bad.cur = 'Enter your current password.';
    if (n.length < MIN) bad.new = `Use at least ${MIN} characters.`;
    else if (n === c) bad.new = 'Pick a password you haven\'t used before.';
    if (!bad.cur && !bad.new && rep.current.value !== n) bad.rep = 'The two passwords don\'t match.';
    if (bad.cur || bad.new || bad.rep) { fail(bad); return; }
    flushSync(() => setBusy(true));
    try {
      await request('/v1/auth/password/change/', { method: 'POST', body: { currentPassword: c, password: n, confirmPassword: n } });
      close(); L.toast('Password changed', 'check');
    } catch (err) {
      const d = (err && err.details) || {};
      const msg = k => (Array.isArray(d[k]) ? d[k][0] : typeof d[k] === 'string' ? d[k] : '');
      if (msg('currentPassword')) fail({ cur: msg('currentPassword') });
      else if (msg('password') || msg('confirmPassword')) fail({ new: msg('password') || msg('confirmPassword') });
      else fail({ cur: (err && err.status >= 500) || !(err && err.status) ? 'Could not reach Linkloom. Try again in a minute.' : ((err && err.message) || 'That didn\'t work. Try again.') });
    }
  };
  const field = (k, id, label, ref, extra) => (
    <div className={'field' + (errs[k] ? ' is-err' : '')} data-f={k}><label htmlFor={id}>{label}</label>
      <input className="input" id={id} type="password" ref={ref} aria-invalid={errs[k] ? 'true' : undefined} aria-describedby={id + '-e'} onInput={() => clr(k)} {...extra} />
      <p className="err" id={id + '-e'} aria-live="polite">{errs[k] || ''}</p></div>
  );
  return (
    <form className="sec-pw" noValidate ref={form} onSubmit={submit}>
      {lead ? <p>{lead}</p> : null}
      {field('cur', 'sec-cur', 'Current password', cur, { autoComplete: 'current-password' })}
      {field('new', 'sec-new', 'New password', nw, { autoComplete: 'new-password', maxLength: 128 })}
      {field('rep', 'sec-rep', 'Type it again', rep, { autoComplete: 'new-password', maxLength: 128 })}
      <p className="sec-pw-n"><Icon n="info" /><span>{`At least ${MIN} characters. Your other devices may need to sign in again.`}</span></p>
      <div className="sec-acts"><Lq type="submit" className="lq-p" disabled={busy}>{busy ? 'Changing…' : 'Change password'}</Lq><button className="btn-q" type="button" data-cancel="" onClick={() => close()}>Cancel</button></div>
    </form>
  );
}
const changePassword = () => L.openSheet({ title: 'Change password', body: o => <PasswordForm close={o.close} /> });
const mustChangePassword = () => L.openSheet({ title: 'Choose your own password', body: o => <PasswordForm close={(...a) => { o.close(...a); L.go('/home'); }}
  lead="You signed in with a temporary password. Choose your own before you continue: until then the console cannot load anything else." /> });

/* ---------- your authenticator: replace the app (new phone, or moving apps) ---------- */
const CODE = /^\d{6}$/;
function ReplaceMfa({ close }) {
  const [step, setStep] = useState('check');                 // check: password + current code; scan: new key + new code
  const [pw, setPw] = useState(''), [code, setCode] = useState(''), [key, setKey] = useState(null);
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const digits = v => v.replace(/\D/g, '').slice(0, 6);
  const why = e => (e && (e.code === 'MFA_INVALID' || e.code === 'INVALID_CODE') ? 'That code didn\'t match. Codes change every 30 seconds.'
    : e && (e.code === 'INVALID_CREDENTIALS' || e.code === 'INVALID_PASSWORD') ? 'That password isn\'t right.' : errText(e));
  const check = async e => {
    e.preventDefault();
    if (busy) return;
    if (!pw) { setErr('Enter your password.'); return; }
    if (!CODE.test(code)) { setErr('Enter the 6-digit code from your current app.'); return; }
    flushSync(() => { setBusy(true); setErr(''); });
    try {
      const d = (await api.mfaReset({ password: pw, code })) || {};
      if (!d.otpauthUrl && !d.secret) throw new Error('The backend did not send the key for the new app.');
      flushSync(() => { setKey({ secret: String(d.secret || ''), url: String(d.otpauthUrl || '') }); setPw(''); setCode(''); setStep('scan'); setBusy(false); });
    } catch (er) { flushSync(() => { setBusy(false); setErr(why(er)); }); }
  };
  const finish = async e => {
    e.preventDefault();
    if (busy) return;
    if (!CODE.test(code)) { setErr('Enter the 6-digit code from your new app.'); return; }
    flushSync(() => { setBusy(true); setErr(''); });
    try { await api.mfaResetConfirm({ code }); close(); L.toast('Authenticator replaced', 'check'); }
    catch (er) { flushSync(() => { setBusy(false); setErr(why(er)); }); }
  };
  const codeField = (label, id) => (
    <div className="field"><label htmlFor={id}>{label}</label>
      <input className="input num sec-code" id={id} type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456" value={code} onChange={e => { setCode(digits(e.target.value)); setErr(''); }} /></div>
  );
  return step === 'check' ? (
    <form className="sec-pw" noValidate onSubmit={check}>
      <p>First confirm it's you. Your current app keeps working until you finish with the new one.</p>
      <div className="field"><label htmlFor="mfa-pw">Your password</label>
        <input className="input" id="mfa-pw" type="password" autoComplete="current-password" value={pw} onChange={e => { setPw(e.target.value); setErr(''); }} /></div>
      {codeField('Code from your current app', 'mfa-old')}
      {err ? <p className="err" role="alert">{err}</p> : null}
      <div className="sec-acts"><Lq type="submit" className="lq-p" disabled={busy}>{busy ? 'Checking…' : 'Continue'}</Lq><button className="btn-q" type="button" onClick={() => close()}>Cancel</button></div>
    </form>
  ) : (
    <form className="sec-pw" noValidate onSubmit={finish}>
      <MfaKey secret={key.secret} url={key.url} />
      {codeField('Code from your new app', 'mfa-new')}
      {err ? <p className="err" role="alert">{err}</p> : null}
      <div className="sec-acts"><Lq type="submit" className="lq-p" disabled={busy}>{busy ? 'Checking…' : 'Switch to the new app'}</Lq><button className="btn-q" type="button" onClick={() => close()}>Cancel</button></div>
    </form>
  );
}
const replaceMfa = () => L.openSheet({ title: 'Replace your authenticator app', body: o => <ReplaceMfa close={o.close} /> });

/* ---------- the admin team ---------- */
function Team({ meId }) {
  const r = useLoad(() => api.team().then(p => p.rows.map(toAdmin)), []);
  const reset = a => confirm({
    title: `Reset ${a.name}'s authenticator?`, cta: 'Reset authenticator', danger: true,
    lead: <p>{`${a.name} has to set up a new authenticator app the next time they sign in. Do this only after confirming it is really them, for example on a call.`}</p>,
    reasons: ['Lost or replaced their phone', 'Locked out of their app', 'Security concern'],
    run: ({ text, note }) => api.resetTeamMfa(a.id, { reason: text, note }),
    toast: 'Authenticator reset · Logged to audit', done: () => r.reload()
  });
  if (r.err) return <p className="muted">{errText(r.err)}</p>;
  if (r.loading && !r.data) return <p className="muted">Loading the admin team.</p>;
  const rows = r.data || [];
  if (!rows.length) return <p className="muted">No admins listed.</p>;
  return (
    <ul className="sec-team">{rows.map(a => {
      const me = a.id && a.id === meId, off = /suspend|disabled|inactive/.test(a.status);
      return (
        <li className="sec-team-i" key={a.id || a.email}>
          <span className={'sec-av' + (me ? ' is-me' : '')} aria-hidden="true">{L.initials(a.name || a.email)}</span>
          <div className="sec-team-t">
            <p><b>{a.name || a.email}</b>{me ? <span className="sec-n">(you)</span> : null}{a.role ? <span className="pill pill-paper sec-role">{a.role}</span> : null}
              {off ? <span className="pill pill-err sec-role">Suspended</span> : null}</p>
            <p className="sec-team-m"><span>{a.email}</span>
              <span>{a.mfa ? <><i className="sec-on"></i>Authenticator on</> : 'Authenticator not set up'}</span>
              <span>{a.lastSeen ? `Last sign-in ${L.ago(a.lastSeen)}` : 'Never signed in'}</span></p>
          </div>
          <div className="sec-team-a">{!me && a.mfa && can('team') ? <button className="btn-q" type="button" onClick={() => reset(a)}>Reset authenticator</button> : null}</div>
        </li>
      );
    })}</ul>
  );
}

function SignOutAll({ close }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    flushSync(() => { setBusy(true); setErr(''); });
    try { await request('/v1/auth/logout-all/', { method: 'POST' }); clearAuth(); close(true); signOut(); }
    catch (e) { flushSync(() => { setBusy(false); setErr('That didn\'t go through. Try again in a minute.'); }); }
  };
  return (
    <div className="sec-pw">
      <p>Every device signed in to your Linkloom account is signed out, including this one, the website and the apps. You'll need your password to come back.</p>
      {err ? <p className="err" role="alert">{err}</p> : null}
      <div className="sec-acts"><Lq className="lq-p" onClick={go} disabled={busy}>{busy ? 'Signing out…' : 'Sign out everywhere'}</Lq><button className="btn-q" type="button" onClick={() => close()}>Cancel</button></div>
    </div>
  );
}
const signOutAll = () => L.openSheet({ title: 'Sign out of every device?', body: o => <SignOutAll close={o.close} /> });

const SES_COLS = ['device', 'userAgent', 'ip', 'ipAddress', 'location', 'createdAt', 'lastSeenAt', 'lastUsedAt', 'expiresAt', 'current'];
function MySessions({ id }) {
  const r = useLoad(() => (id ? api.sessions(id) : Promise.resolve({ rows: [] })), [id]);
  const others = () => decide({ title: 'Revoke your other sessions?', confirm: 'Revoke', tone: 'danger', toast: 'Sessions revoked',
    intro: 'Every session of your account is blacklisted, including this one; you will be signed out.',
    run: () => api.revokeSessions(id, { reason: 'Revoked by the account owner from Security' }), done: () => signOut() });
  const rows = r.data ? r.data.rows : [];
  const have = new Set(rows.flatMap(x => Object.keys(x || {})));
  const cols = SES_COLS.filter(k => have.has(k));
  return <>
    {r.err ? <p className="muted">{errText(r.err)}</p> : r.loading ? <p className="muted">Loading your sessions.</p>
      : rows.length ? <Table rows={rows} cols={cols.length ? cols : undefined} /> : <p className="muted">No active sessions listed.</p>}
    {id ? <button className="btn-q" type="button" onClick={others}>Revoke every session</button> : null}
  </>;
}

export default function Security({ param }) {
  const root = useRef(null);
  const me = store.s.me;
  const [acct, setAcct] = useState(null);                  // the account as the API has it now
  useEffect(() => {
    let on = true;
    get('/v1/auth/me/').then(d => on && setAcct((d && d.user) || d || null), () => {});
    return () => { on = false; };
  }, []);
  useLayoutEffect(() => { mo('stagger', L.$$('.sec-card, .sec-mfa', root.current)); }, []);
  useEffect(() => { if (param === 'password') mustChangePassword(); }, [param]);
  const a = acct || {};
  const name = a.fullName || me.name, email = a.email || me.email;
  return (
    <div className="view-in sec no-anchor" ref={root}>
      <header className="page-h">
        <div className="t"><p className="t-eyebrow">Your admin account</p><h1 className="t-h1">Security</h1>
          <p className="muted sec-lede">Your account, your password, and where you are signed in.</p></div>
        <Lq className="lq-s sec-out-top" data-out="" onClick={() => signOut()}><Icon n="logout" className="ic" />Sign out</Lq>
      </header>

      <div className="sec-grid">
        <div className="sec-main">
          <section className="card sec-card" aria-labelledby="secMeH">
            <div className="sec-h"><div><h2 className="t-h3" id="secMeH">Your account</h2></div></div>
            <dl className="sec-kv">
              <div><dt>Name</dt><dd>{name || '—'}</dd></div>
              <div><dt>Email</dt><dd>{email || '—'}{a.emailVerified === false ? ' · not verified' : ''}</dd></div>
              {a.phone ? <div><dt>Phone</dt><dd className="num">{a.phone}</dd></div> : null}
              <div><dt>Role</dt><dd>{a.role ? a.role.charAt(0).toUpperCase() + a.role.slice(1) : 'Admin'}</dd></div>
              <div><dt>Admin role</dt><dd>{ROLE_NAME[a.adminRole || me.adminRole] || a.adminRole || me.adminRole || '—'}</dd></div>
            </dl>
          </section>
          <section className="card sec-card" aria-labelledby="secSesH">
            <div className="sec-h"><div><h2 className="t-h3" id="secSesH">Where you are signed in</h2></div></div>
            <MySessions id={me.id || a.id} />
          </section>
          <section className="card sec-card" aria-labelledby="secTeamH">
            <div className="sec-h"><div><h2 className="t-h3" id="secTeamH">Admin team</h2>
              <p className="muted t-small">{can('team') ? 'Reset an admin\'s authenticator if they lose their phone. They set up a new one at their next sign-in.' : `Resetting another admin's authenticator needs the ${whoCan('team')} role.`}</p></div></div>
            <Team meId={me.id || a.id} />
          </section>
        </div>

        <aside className="sec-side">
          <section className="ink-card dark sec-mfa" aria-labelledby="secMfaH">
            <p className="t-eyebrow">Two-step sign-in</p>
            <h2 className="t-h2" id="secMfaH">On for every admin</h2>
            <p className="sec-mfa-f"><Icon n="info" /><span>You sign in with your password and then a 6-digit code from your authenticator app. New phone? Move to a new app here first.</span></p>
            <Lq className="lq-s lq-sm sec-mfa-b" onClick={replaceMfa}>Replace authenticator app</Lq>
          </section>

          <section className="card sec-card sec-pol" aria-labelledby="secPolH">
            <div className="sec-h"><h2 className="t-h3" id="secPolH">Password</h2></div>
            <p className="muted t-small">{`Change the password of your Linkloom account. It must be at least ${MIN} characters.`}</p>
            <Lq className="lq-s lq-sm" data-pw="" onClick={changePassword}>Change password</Lq>
          </section>

          <section className="card sec-card sec-out" aria-labelledby="secOutH">
            <h2 className="t-h3" id="secOutH">Sign out</h2>
            <p className="muted t-small">Sign out of this tab, or of every device signed in to your account.</p>
            <Lq className="lq-p" data-out="" onClick={() => signOut()}><Icon n="logout" className="ic" />Sign out of this device</Lq>
            <button className="btn-q" type="button" data-outall="" onClick={signOutAll}>Sign out of every device</button>
          </section>
        </aside>
      </div>
    </div>
  );
}

L.register('security', { title: 'Security', nav: 'security', Component: Security });
