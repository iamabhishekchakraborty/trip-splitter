import { useEffect, useRef, useState } from 'react';
import { googleEnabled, renderGoogleButton } from '../lib/google';
import { hideInvitation, pendingInvitation } from '../lib/inviteLink';

const googleErrors = {
  blocked: 'Google sign-in can’t open a pop-up. Check your browser or extension settings for this site, then refresh the page.',
  unavailable: 'Google sign-in couldn’t load. Open this page in your browser and refresh to try again.'
};

export default function SignIn({ onGoogle, onSendOtp, info, error }) {
  const [invited] = useState(() => Boolean(pendingInvitation()));
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [googleStatus, setGoogleStatus] = useState(googleEnabled ? 'loading' : 'off');
  const googleUnavailable = !googleEnabled || Boolean(googleErrors[googleStatus]);
  const button = useRef(null);

  useEffect(() => {
    hideInvitation();
    if (!googleEnabled) return;
    const controller = new AbortController();
    const container = button.current;
    async function exchange(credential, nonce) {
      setBusy('google');
      setFailed('');
      try {
        if (credential && await onGoogle(credential, nonce)) return;
      } catch {
        // Never display or log provider responses.
      }
      if (controller.signal.aborted) return;
      setBusy('');
      setFailed('Google sign-in didn’t finish. Please try again.');
      setAttempt(n => n + 1);
    }
    setGoogleStatus('loading');
    function updateGoogleStatus(status) {
      if (controller.signal.aborted) return;
      setGoogleStatus(status);
      if (status !== 'ready') setFailed(googleErrors[status] || '');
    }
    renderGoogleButton(container, exchange, controller.signal, updateGoogleStatus)
      .catch(() => updateGoogleStatus('unavailable'));
    return () => {
      controller.abort();
      container.replaceChildren();
    };
  }, [attempt]);

  async function sendLink(event) {
    event.preventDefault();
    if (busy || !email.trim()) return;
    setBusy('email');
    setFailed('');
    try {
      if (await onSendOtp(email.trim())) setEmail('');
    } catch {
      setFailed('Unable to request a link. Check your connection and try again.');
    } finally {
      setBusy('');
    }
  }

  return (
    <main className="sign-in">
      <section className="login-card" aria-labelledby="login-title">
        <img src="/favicon-192.png" alt="" width="72" height="72" />
        <h1 id="login-title">Trip Splitter</h1>
        <p className="login-intro">Create or join a trip, split expenses with friends and see who owes whom.</p>
        {invited && (
          <p className="info-banner">Sign in to join this trip. If you were invited by email, use that address.</p>
        )}
        {googleStatus === 'loading' && <p role="status">Loading Google sign-in…</p>}
        {googleEnabled && <div className="google-button" ref={button} hidden={Boolean(busy) || googleUnavailable} />}
        {googleStatus === 'clicked' && !busy && (
          <p className="login-note">No pop-up? Check your browser or extension settings for this site, then try again.</p>
        )}
        {!googleUnavailable && googleStatus !== 'loading' && !busy && (
          <p className="login-note">Trip members will see your Google name unless you’ve chosen a display name. You can edit it in Account.</p>
        )}
        {busy === 'google' && <p role="status">Signing in…</p>}
        {failed && <p className="error-banner" role="alert">{failed}</p>}
        <details open={googleUnavailable}>
          <summary>{googleEnabled ? 'Existing email sign-in' : 'Sign in with email'}</summary>
          <form className="stack compact" onSubmit={sendLink}>
            <p id="email-help">Only addresses set up for email sign-in can receive a login link.</p>
            <label>
              Email address
              <input type="email" name="email" autoComplete="email" required aria-describedby="email-help"
                value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" />
            </label>
            <button type="submit" disabled={Boolean(busy)}>
              {busy === 'email' ? 'Sending…' : 'Send login link'}
            </button>
          </form>
        </details>
        {!failed && (error ? <p className="error-banner" role="alert">{error}</p>
          : info && <p className="info-banner" role="status">{info}</p>)}
        <p className="login-note">No password required.</p>
        <footer>
          <a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a>
          <span aria-hidden="true">·</span>
          <a href="/terms.html" target="_blank" rel="noopener">Terms of Service</a>
        </footer>
      </section>
    </main>
  );
}
