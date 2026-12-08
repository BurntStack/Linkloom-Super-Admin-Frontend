/* The key for a new authenticator app: a QR code to scan (from otpauthUrl) and the same key as text for typing in.
   Used by the first sign-in (Auth.jsx) and by "Replace authenticator app" (Security.jsx). Classes are .mfa-*. */
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import L from '../lib/core.js';
import Icon from './Icon.jsx';

export default function MfaKey({ secret = '', url = '' }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    let on = true;
    setSvg('');
    if (url) QRCode.toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M', color: { dark: '#121212', light: '#ffffff' } })
      .then(s => on && setSvg(s), () => {});
    return () => { on = false; };
  }, [url]);
  const plain = String(secret).replace(/\s+/g, '');
  const copy = () => {
    if (!navigator.clipboard) return;
    navigator.clipboard.writeText(plain).then(() => L.toast('Key copied', 'check'), () => {});
  };
  return (
    <div className="mfa-key">
      {url ? <div className="mfa-qr" role="img" aria-label="QR code for your authenticator app">
        {svg ? <span dangerouslySetInnerHTML={{ __html: svg }} /> : <span className="mfa-qr-wait">Drawing the code…</span>}</div> : null}
      <div className="mfa-key-t">
        <ol className="mfa-steps">
          <li>Open an authenticator app on your phone, such as Google Authenticator or Microsoft Authenticator.</li>
          <li>Add an account and scan this QR code.</li>
          <li>Type the 6-digit code the app shows.</li>
        </ol>
        {plain ? <div className="mfa-secret"><p className="t-label">Can't scan? Type this key instead</p>
          <p className="mfa-secret-r"><code className="num">{plain.replace(/(.{4})/g, '$1 ').trim()}</code>
            <button className="btn-q" type="button" onClick={copy}><Icon n="paperclip" />Copy</button></p></div> : null}
      </div>
    </div>
  );
}
