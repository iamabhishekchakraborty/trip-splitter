import { formatDateTime } from '../lib/format';
import { useMemo, useRef, useState } from 'react';
import Icon from './Icon';

// Supabase limits each list to the current user's scope. Pending and closed
// invitations never include a reusable token or the invitee's email.
export default function GroupAccessPanel({
  session,
  isOwner,
  creatorId,
  requests,
  saving,
  onLeave,
  onDecision,
  onRefresh,
  readOnly,
  tripName,
  memberships,
  invites,
  pastInvites,
  onCreateInvite,
  onRemoveMember,
  onUpdateRole
}) {
  const [inviteEmail, setInviteEmail] = useState('');
  const [busyInvite, setBusyInvite] = useState(false);
  const [showPastInvites, setShowPastInvites] = useState(false);
  const leaveDialog = useRef(null);
  const currentUserId = session?.user?.id;

  const ownerCount = useMemo(
    () => memberships.filter((m) => m.role === 'owner').length,
    [memberships]
  );
  const isSoleOwner = isOwner && ownerCount <= 1;

  const sortedMembers = useMemo(
    () => [...memberships].sort((a, b) => {
      if (a.user_id === currentUserId) return -1;
      if (b.user_id === currentUserId) return 1;
      return new Date(a.created_at) - new Date(b.created_at);
    }),
    [memberships, currentUserId]
  );

  async function handleInviteSubmit(e) {
    e.preventDefault();
    if (readOnly) return;

    setBusyInvite(true);
    try {
      const created = await onCreateInvite({
        invited_email: inviteEmail.trim() || null
      });
      // Keep what was typed if creation failed (App.jsx shows the error).
      if (created === false) return;
      setInviteEmail('');
    } finally {
      setBusyInvite(false);
    }
  }

  /**
   * Frontend-side guards before calling `onUpdateRole`, in order: block
   * demoting the sole remaining owner, block changing your own role at
   * all, then (for an actual change) a `window.confirm` - a stronger
   * one when the new role is `'owner'`, which explains that the person gets
   * full owner powers and that the caller stays an owner too
   * (`update_trip_member_role` changes only the target's row, so after
   * promoting someone both people are owners). See the file header: these
   * checks mirror, but do not replace, the server-side enforcement.
   */
  function handleRoleChange(membership, newRole) {
    const label = membership.display_name || 'this user';
    const isCurrentUser = membership.user_id === currentUserId;
    const isLastOwner = membership.role === 'owner' && ownerCount <= 1;

    if (isLastOwner && newRole !== 'owner') {
      alert('Cannot demote the last owner. Promote another member to owner first.');
      return;
    }

    if (isCurrentUser && newRole !== membership.role) {
      alert('You cannot change your own role.');
      return;
    }

    if (newRole === 'owner') {
      const confirmed = window.confirm(
        `Make ${label} an owner?\n\nOwners can manage members, expenses and the group. They can remove or demote other owners except the protected creator. You will remain an owner.`
      );
      if (!confirmed) return;
    } else if (newRole !== membership.role) {
      const confirmed = window.confirm(
        `Change ${label}'s role from ${membership.role} to ${newRole}?`
      );
      if (!confirmed) return;
    }

    onUpdateRole(membership.user_id, newRole);
  }

  /** Confirms via `window.confirm` before calling `onRemoveMember`. The server independently refuses to remove the last owner - see the file header. */
  function handleRemove(membership) {
    const label = membership.display_name || 'this user';
    const confirmed = window.confirm(
      `Remove ${label} from this group?\n\nThey will lose access immediately.`
    );
    if (confirmed) onRemoveMember(membership.user_id);
  }

  function confirmLeave() {
    if (isSoleOwner || readOnly || saving) return;
    leaveDialog.current.close();
    onLeave();
  }

  function revoke(id) {
    if (window.confirm('Revoke this invitation? The link and any pending request will stop working immediately.')) {
      onDecision(id, 'revoke');
    }
  }

  function renderInviteCard(invite, isActive) {
    const status = invite.revoked_at ? 'Revoked' : invite.declined_at ? 'Declined' : invite.accepted_at ? 'Used' : 'Expired';
    const ended = invite.revoked_at || invite.declined_at || invite.accepted_at || invite.expires_at;
    const inviteUrl = `${window.location.origin}${window.location.pathname}?invite=${invite.token}`;
    return (
      <article
        key={invite.id}
        className="subdued-panel stack compact"
        data-invite-state={isActive ? 'active' : 'history'}
      >
        <p className="eyebrow">
          {isActive ? '🟢 Active' : status}
        </p>
        {isActive ? (
          <>
            <p className="eyebrow">Invite link</p>
            <div className="inline-form">
              <input readOnly value={inviteUrl} style={{ fontSize: '0.8rem' }} />
              <button
                type="button"
                className="secondary-button"
                onClick={() => navigator.clipboard.writeText(inviteUrl)}
              >
                Copy
              </button>
            </div>
            <button
              type="button"
              className="secondary-button whatsapp-share"
              onClick={() => {
                const message = `You're invited to join "${tripName || 'our trip group'}" on Trip Splitter!\n${inviteUrl}`;
                window.open(`https://wa.me/?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
              }}
              title="Opens WhatsApp with the invite link ready to send"
            >
              Share via WhatsApp
            </button>
          </>
        ) : null}
        {isActive ? (
          <>
            <p className="muted">Email: {invite.invited_email || 'Any authenticated user'}</p>
            <p className="muted">{invite.requires_approval ? 'Owner approval required' : 'Direct invitation'} · Expires {formatDateTime(invite.expires_at)}</p>
            <button type="button" className="danger-button" disabled={saving} onClick={() => revoke(invite.id)}>Revoke</button>
          </>
        ) : <p className="muted">{status}: {formatDateTime(ended)}</p>}
      </article>
    );
  }

  return (
    <section className="card stack access-panel">
      <h2 className="panel-title"><Icon name="shield" />Roles and invitations</h2>

      {/* Members list */}
      <div className="roster">
        {sortedMembers.length ? sortedMembers.map((membership) => {
          const isCurrentUser = membership.user_id === currentUserId;
          const isLastOwner = membership.role === 'owner' && ownerCount <= 1;
          const protectedCreator = membership.user_id === creatorId;
          const canManage = !readOnly && isOwner && !isCurrentUser && !isLastOwner && !protectedCreator;

          return (
            <article className="roster-entry" key={membership.user_id}>
              <div className="member-identity">
                <span className="avatar" aria-hidden="true">
                  {Array.from(membership.display_name || 'Member')[0].toUpperCase()}
                </span>
                <div className="stack mini">
                  <div>
                    <strong>{membership.display_name || 'Member'}</strong>
                    {isCurrentUser && <span className="muted"> (you)</span>}
                  </div>
                  <p className="role-detail">
                    <span className="role-label"><span className="sr-only">Role: </span>{isLastOwner ? 'sole owner' : membership.role}</span>
                    {protectedCreator && <span>Creator</span>}
                  </p>
                </div>
              </div>
              {(canManage || (isCurrentUser && !readOnly)) && (
                <div className="row wrap-gap roster-actions">
                  {isCurrentUser && !readOnly && (
                    <button type="button" className="danger-button" disabled={saving}
                      aria-haspopup="dialog" onClick={() => leaveDialog.current.showModal()}>
                      <Icon name="leave" />Leave group
                    </button>
                  )}
                  {canManage ? (
                    <select
                      aria-label={`Role for ${membership.display_name || 'member'}`}
                      value={membership.role}
                      disabled={saving}
                      onChange={(e) => handleRoleChange(membership, e.target.value)}
                    >
                      <option value="member">Member</option>
                      <option value="owner">Owner</option>
                    </select>
                  ) : null}
                  {canManage ? (
                    <button
                      type="button"
                      className="danger-button"
                      disabled={saving}
                      onClick={() => handleRemove(membership)}
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              )}
            </article>
          );
        }) : <p className="muted">No group users found yet.</p>}
      </div>

      {!readOnly && (
        <div className="stack compact">
          <dialog ref={leaveDialog} className="leave-dialog" data-blocked={isSoleOwner}
            aria-labelledby="leave-title" aria-describedby="leave-details">
            <div className="leave-content">
              <div className="leave-symbol"><Icon name={isSoleOwner ? 'shield' : 'leave'} /></div>
              <h2 id="leave-title">{isSoleOwner ? 'You’re the only owner' : `Leave “${tripName}”?`}</h2>
              <div className="stack compact" id="leave-details">
                {isSoleOwner ? (
                  memberships.length > 1
                    ? <p>Before you leave, choose <strong>Owner</strong> from the menu next to another member’s name.</p>
                    : <p>Invite someone to the group first. Once they join, make them an owner before you leave.</p>
                ) : (
                  <>
                    {creatorId === currentUserId && <p className="creator-warning">You’ll permanently give up creator protection.</p>}
                    <p>You’ll lose access immediately. Your expenses and balances will stay in the group.</p>
                    <p>You’ll need a new invitation to return as a member.</p>
                  </>
                )}
              </div>
              <div className="leave-actions">
                <button type="button" className={isSoleOwner ? 'primary-button' : 'secondary-button'} onClick={() => leaveDialog.current.close()}>
                  {isSoleOwner ? 'Got it' : 'Stay in group'}
                </button>
                {!isSoleOwner && (
                  <button type="button" className="danger-button" disabled={saving} onClick={confirmLeave}>
                    Leave group
                  </button>
                )}
              </div>
              <button className="dialog-close" aria-label="Close" type="button" onClick={() => leaveDialog.current.close()}>
                <Icon name="close" />
              </button>
            </div>
          </dialog>
          <div className="row wrap-gap between">
            <h3>{isOwner ? 'Pending join requests' : 'Requests from your invites'} <span className="count">{requests.length}</span></h3>
            <button className="refresh-button" type="button" aria-label="Refresh requests" title="Refresh requests" onClick={onRefresh} disabled={saving}><Icon name="refresh" />Refresh</button>
          </div>
          {requests.map(request => (
            <article className="subdued-panel stack compact" data-invite-state="pending" key={request.id}>
              <strong>{request.requester}</strong>
              <p className="muted">Invited by {request.inviter || 'a member'} · Requested {formatDateTime(request.requested_at)}</p>
              <p className="muted">Expires {formatDateTime(request.expires_at)}</p>
              {isOwner ? (
                <div className="row wrap-gap">
                  <button className="primary-button" type="button" disabled={saving} onClick={() => onDecision(request.id, 'approve')}>Approve</button>
                  <button type="button" className="secondary-button" disabled={saving} onClick={() => onDecision(request.id, 'decline')}>Decline</button>
                </div>
              ) : (
                <button className="danger-button" type="button" disabled={saving} onClick={() => revoke(request.id)}>Revoke</button>
              )}
            </article>
          ))}
        </div>
      )}

      {!readOnly && (
        <form className="stack invite-form" onSubmit={handleInviteSubmit}>
          <div>
            <h3>Create invite</h3>
            <p className="muted">Each link works once. {isOwner ? 'The recipient can join immediately.' : 'An owner must approve each request.'}</p>
          </div>
          <label>
            <span>Invite email (optional)</span>
            <input type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="friend@example.com" aria-describedby="invite-note" />
          </label>
          <p id="invite-note" className="muted">Add an email to restrict who can join.</p>
          <button type="submit" disabled={busyInvite || saving}>
            <Icon name="link" />{busyInvite ? 'Creating...' : 'Create invite link'}
          </button>
        </form>
      )}

      {!readOnly ? (
        <>
          {/* Active invites */}
          <div className="stack compact">
            <p className="eyebrow">Active invites</p>
            {invites.length
              ? invites.map((invite) => renderInviteCard(invite, true))
              : <p className="muted">No active invites. Create one above.</p>
            }
          </div>

          {/* Past invites — collapsed by default */}
          {pastInvites && pastInvites.length ? (
            <div className="stack compact">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setShowPastInvites((v) => !v)}
              >
                {showPastInvites
                  ? 'Hide invite history'
                  : `Show invite history (${pastInvites.length})`}
              </button>
              {showPastInvites
                ? pastInvites.map((invite) => renderInviteCard(invite, false))
                : null}
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
