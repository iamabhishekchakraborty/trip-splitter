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
export async function renderGoogleButton(container, onCredential, signal) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce));
  if (signal.aborted) return;
  const id = await loadGoogle();
  if (signal.aborted) return;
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
    width: Math.min(container.clientWidth, 400)
  });
}
