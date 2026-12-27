'use client';

import { useEffect, useRef, useState } from 'react';

export default function ConnectWhatsAppPage() {
  const [sdkReady, setSdkReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState('');
  const [message, setMessage] = useState('Connect the WhatsApp Business number owned by this pharmacy.');
  const [connection, setConnection] = useState(null);
  const signupRef = useRef({ code: null, result: null, state: null, submitted: false });

  useEffect(() => {
    if (window.FB) { setSdkReady(true); return; }
    window.fbAsyncInit = () => setSdkReady(true);
    if (!document.getElementById('facebook-jssdk')) {
      const script = document.createElement('script');
      script.id = 'facebook-jssdk';
      script.src = 'https://connect.facebook.net/en_US/sdk.js';
      script.async = true;
      script.defer = true;
      script.crossOrigin = 'anonymous';
      document.body.appendChild(script);
    }
    const onMessage = event => {
      let host = '';
      try { host = new URL(event.origin).hostname; } catch { return; }
      if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return;
      const data = event.data;
      if (!data || data.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (data.event === 'CANCEL') {
        setBusy(false);
        setMessage('You cancelled the Meta signup. You can start again when ready.');
        return;
      }
      if (data.event === 'ERROR') {
        setBusy(false);
        setMessage('Meta reported a signup error. Check the Meta app configuration and try again.');
        return;
      }
      if (data.event === 'FINISH' || data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        signupRef.current.result = data;
        finishIfReady();
      }
    };
    function finishIfReady() {
      const pending = signupRef.current;
      if (!pending.code || !pending.result || !pending.state || pending.submitted) return;
      pending.submitted = true;
      complete(pending);
    }
    async function complete(pending) {
      try {
        const response = await fetch('/api/whatsapp/embedded-signup/complete', {
          method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ state: pending.state, code: pending.code, signupResult: pending.result, pin: pending.pin })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'WhatsApp connection failed.');
        setConnection(data.connection);
        setMessage(data.coexistence
          ? 'WhatsApp Business App connection completed. Confirm webhook delivery and messaging permissions before customer testing.'
          : 'WhatsApp number connected and registered. Confirm webhook delivery before customer testing.');
      } catch (error) {
        setMessage(error.message || 'WhatsApp connection failed. Start a fresh signup session.');
      } finally {
        setBusy(false);
        signupRef.current = { code: null, result: null, state: null, submitted: false };
      }
    }
    window.__rxdeskSignupReady = { finishIfReady, setBusy, setMessage };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      delete window.__rxdeskSignupReady;
    };
  }, []);

  async function connect() {
    if (!sdkReady || !window.FB) { setMessage('Meta login is still loading. Please wait a moment.'); return; }
    if (!/^\\d{6}$/.test(pin)) { setMessage('Enter a six-digit registration PIN. For a WhatsApp Business App coexistence flow, the PIN is not used.'); return; }
    setBusy(true);
    setMessage('Preparing a secure signup session…');
    try {
      const response = await fetch('/api/whatsapp/embedded-signup/start', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      const config = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(config.error || 'Could not start Meta signup.');
      if (!window.__rxdeskFbInitialized) {
        window.FB.init({ appId: config.appId, cookie: true, xfbml: false, version: config.graphVersion });
        window.__rxdeskFbInitialized = true;
      }
      signupRef.current = { code: null, result: null, state: config.state, submitted: false, pin };
      const ready = window.__rxdeskSignupReady;
      window.FB.login(result => {
        const code = result?.authResponse?.code;
        if (!code) {
          setBusy(false);
          setMessage('Meta did not return an authorization code. Check the app roles, allowed domains and Embedded Signup configuration.');
          return;
        }
        signupRef.current.code = code;
        ready?.finishIfReady?.();
      }, {
        config_id: config.configId,
        response_type: 'code',
        override_default_response_type: true,
        auth_type: 'rerequest',
        extras: { version: 'v5' }
      });
    } catch (error) {
      setBusy(false);
      setMessage(error.message || 'Could not start Meta signup.');
    }
  }

  return <main className="shell">
    <header className="topbar">
      <a className="brand" href="/"><span className="brandMark">Rx</span><span><strong>RxDesk</strong><small>PHARMACY OPERATIONS</small></span></a>
      <a className="quietButton" href="/">Back to workspace</a>
    </header>
    <section className="authWrap">
      <div className="authCard">
        <p className="eyebrow">PHARMACY CHANNEL SETUP</p>
        <h1>Connect WhatsApp.</h1>
        <p className="muted">Connect this pharmacy's own WhatsApp Business number. Customers will continue messaging that number directly.</p>
        <label>Six-digit registration PIN
          <input inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={event => setPin(event.target.value.replace(/\\D/g, '').slice(0, 6))} placeholder="Create or enter a 6-digit PIN"/>
        </label>
        <p className="small">For standard Cloud API onboarding, Meta requires a six-digit two-step verification PIN. It is sent only during registration and is not stored by RxDesk. If you use WhatsApp Business App coexistence, the PIN is not used.</p>
        <button className="primaryButton" onClick={connect} disabled={busy || !sdkReady || pin.length !== 6}>{busy ? 'Connecting…' : sdkReady ? 'Continue with Meta' : 'Loading Meta login…'}</button>
        <p className="message" role="status">{message}</p>
        {connection && <div className="panel">
          <p className="eyebrow">CONNECTED NUMBER</p>
          <h2>{connection.displayPhoneNumber || connection.phoneNumberId}</h2>
          <p>{connection.verifiedName || 'WhatsApp Business number'}</p>
          <p className="small">Status: {connection.status}</p>
        </div>}
        <p className="footnote">This Preview flow does not enable Production message sending. Meta app review, Tech Provider approval, webhook subscription and end-to-end testing are still required before onboarding live pharmacies.</p>
      </div>
    </section>
  </main>;
}
