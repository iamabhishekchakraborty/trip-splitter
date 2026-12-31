// A public web client ID can be present in a build served on multiple domains.
// Only render the popup on its configured JavaScript origin.
const host = import.meta.env.PRODUCTION_HOST;
const origin = import.meta.env.VITE_GOOGLE_ORIGIN?.trim() || (host && 'https://' + host);
const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim();
export const googleEnabled = Boolean(clientId?.endsWith('.apps.googleusercontent.com')
  && origin === location.origin);

let scriptReady;
function loadGoogle() {
  if (!scriptReady) {
    scriptReady = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      const timeout = window.setTimeout(reject, 12000);
      script.onload = () => {
        window.clearTimeout(timeout);
        resolve(window.google?.accounts?.id);
      };
      script.onerror = () => {
        window.clearTimeout(timeout);
        reject();
      };
      document.head.append(script);
    });
  }
  return scriptReady;
}

// Google receives the digest. Only Supabase receives the original random nonce.
export async function renderGoogleButton(container, onCredential, signal, onPopup) {
  // Some extensions remove window.open entirely. Don't open a test window.
  if (typeof window.open !== 'function') return onPopup('blocked');
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce));
  if (signal.aborted) return;
  const id = await loadGoogle();
  if (signal.aborted) return;
  if (typeof window.open !== 'function') return onPopup('blocked');
  let consumed = false;
  id.initialize({
    client_id: clientId,
    ux_mode: 'popup',
    auto_select: false,
    nonce: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''),
    callback(response) {
      if (consumed || signal.aborted) return;
      consumed = true;
      onCredential(response?.credential, nonce);
    }
  });
  id.renderButton(container, {
    type: 'standard', size: 'large', text: 'continue_with',
    click_listener() {
      if (signal.aborted || consumed) return;
      // A callable window.open does not guarantee that a window appeared.
      if (typeof window.open === 'function') return onPopup('clicked');
      consumed = true;
      onPopup('blocked');
    },
    width: Math.min(container.clientWidth, 400)
  });
  onPopup('ready');
}

// Use provider data only for presentation. Never derive a name from an address.
export function googleDisplayName(user) {
  const identity = user.identities?.find(entry => entry.provider === 'google');
  const data = identity?.identity_data;
  const metadata = user.app_metadata?.provider === 'google' ? user.user_metadata : null;
  for (const value of [data?.full_name, data?.name, metadata?.full_name, metadata?.name]) {
    if (typeof value !== 'string') continue;
    const name = value.trim().replace(/\s+/gu, ' ');
    if (name.length <= 80 && /\p{L}/u.test(name) && !/[@＠\p{Cc}\p{Bidi_Control}]/u.test(name)) return name;
  }
  return '';
}
