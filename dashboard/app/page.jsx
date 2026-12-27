'use client';

import { useEffect, useState } from 'react';

export default function HomePage() {
  const [status, setStatus] = useState('Checking backend…');
  const [account, setAccount] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function loadSession() {
    try {
      const response = await fetch('/api/auth/me', { credentials: 'include' });
      if (!response.ok) throw new Error('Backend unavailable');
      const data = await response.json();
      setAccount(data.authenticated ? data : null);
      setStatus('Backend connected');
    } catch {
      setStatus('Backend not connected');
    }
  }

  useEffect(() => { loadSession(); }, []);

  async function signIn(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Sign-in failed');
      setAccount(data);
      setPassword('');
      setMessage('Signed in successfully.');
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
      setAccount(null);
      setMessage('Signed out.');
    } catch {
      setMessage('Could not sign out. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="/"><span className="brandMark">Rx</span><span><strong>RxDesk</strong><small>PHARMACY OPERATIONS</small></span></a>
        <div className="topActions"><span className="status"><i />{status}</span>{account && <button className="quietButton" onClick={signOut} disabled={busy}>Sign out</button>}</div>
      </header>

      {!account ? (
        <section className="authWrap">
          <div className="authCard">
            <p className="eyebrow">PHARMACY WORKSPACE</p>
            <h1>Welcome to RxDesk.</h1>
            <p className="muted">Sign in to manage your pharmacy workspace. Customers continue to use WhatsApp.</p>
            <form onSubmit={signIn}>
              <label>Business email<input type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} placeholder="you@pharmacy.com" /></label>
              <label>Password<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} placeholder="Your password" /></label>
              <button className="primaryButton" disabled={busy || status !== 'Backend connected'}>{busy ? 'Please wait…' : 'Sign in to RxDesk'}</button>
            </form>
            {message && <p className="message" role="status">{message}</p>}
            <p className="footnote">New pharmacy registration remains available in the existing workspace during this migration.</p>
          </div>
        </section>
      ) : (
        <section className="workspace">
          <div className="heading"><div><p className="eyebrow">YOUR PHARMACY</p><h1>{account.pharmacy?.name || 'Pharmacy workspace'}</h1><p className="muted">Signed in as {account.user?.name || account.user?.email}.</p></div><span className="role">{account.user?.role || 'staff'}</span></div>
          <div className="grid">
            <article className="panel"><p className="eyebrow">WORKSPACE</p><h2>Inventory</h2><p className="muted">Manage medicine names, stock and selling prices.</p><span className="coming">Next migration milestone</span></article>
            <article className="panel"><p className="eyebrow">OPERATIONS</p><h2>Prescriptions</h2><p className="muted">Pharmacist review and verification stays mandatory.</p><span className="coming">Next migration milestone</span></article>
            <article className="panel"><p className="eyebrow">CUSTOMER CHANNEL</p><h2>WhatsApp</h2><p className="muted">Customers continue to contact the pharmacy through its WhatsApp Business number.</p><span className="coming">Existing service unchanged</span></article>
          </div>
        </section>
      )}
      <footer>RXDESK · DEVELOPMENT BUILD · NO LIVE SERVICES CHANGED</footer>
    </main>
  );
}
