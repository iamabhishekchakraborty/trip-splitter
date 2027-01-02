import Icon from './Icon';

/**
 * Top-of-page banner: app title, a one-line mode indicator, and a slot
 * for whatever account UI `App.jsx` wants shown on the right (the
 * sign-in form or the signed-in account chip from `AuthPanel.jsx`).
 * Purely presentational - no state, no Supabase/local-store access.
 *
 * @param {Object} props
 * @param {boolean} props.isLocalMode - `true` when running on browser-local data (`lib/localStore.js`) instead of Supabase; flips the mode-indicator text under the title.
 * @param {import('react').ReactNode} [props.accountSlot] - Arbitrary content rendered top-right; omitted entirely (no empty slot markup) when not provided.
 */
export default function Header({ isLocalMode, accountSlot }) {
  return (
    <header className="topbar">
      <h1><span className="brand-mark"><Icon name="plane" /></span>Trip Splitter</h1>
      {isLocalMode && <p className="muted">Draft mode with browser-local data.</p>}
      {accountSlot ? <div className="account-slot">{accountSlot}</div> : null}
    </header>
  );
}
