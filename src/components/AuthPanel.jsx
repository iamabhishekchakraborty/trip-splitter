import { useEffect, useState } from 'react';

// Account controls in the signed-in header.
export default function AuthPanel({ session, profile, onLogout, onUpdateDisplayName }) {
  const [displayName, setDisplayName] = useState(profile?.display_name || '');
  const userEmail = session?.user?.email || '';

  useEffect(() => {
    setDisplayName(profile?.display_name || '');
  }, [profile?.display_name]);

  async function handleDisplayNameSave(e) {
    e.preventDefault();
    if (!displayName.trim()) return;
    await onUpdateDisplayName(displayName.trim());
  }

  return (
    <section className="account-compact" aria-label="Account">
      <div>
        <strong>{profile?.display_name || userEmail || 'Signed in user'}</strong>
        <p className="muted">{userEmail}</p>
      </div>
      <form className="inline-form align-end" onSubmit={handleDisplayNameSave}>
        <label>
          <span>Display name</span>
          <input
            required disabled={!profile} pattern=".*\S.*" title="Enter a display name" maxLength={80}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Your name"
          />
        </label>
        <button type="submit" disabled={!profile}>Save</button>
      </form>
      <button className="secondary-button" type="button" onClick={onLogout}>
        Sign out
      </button>
    </section>
  );
}
