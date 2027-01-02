import { formatAmount } from '../lib/format';
/**
 * Home screen: create a trip, browse active trips as tiles, and (in
 * Supabase mode) a collapsed list of archived trips with a restore
 * action. `trips` already carries a per-trip summary (member/expense
 * counts, total spent) computed upstream - `App.jsx`'s
 * `buildTripSummaries` in Supabase mode, `lib/localStore.js`'s
 * `getTripSummaries` in local mode - this component only renders it.
 *
 * Local mode has no archiving (there is no `trips.archived_at` concept
 * in `lib/localStore.js`), so `archivedTrips` is always empty there
 * and the "Show archived groups" section never renders - not a
 * special case this component handles, just a consequence of every
 * local-mode trip having a falsy `archived_at`.
 */

import { useMemo, useState } from 'react';

/**
 * @param {Object} props
 * @param {Array<Object>} props.trips - Summaries with accessRole, pendingCount and archived_at.
 * @param {(name: string) => Promise<boolean>} props.onAddTrip - Resolves `false` when creation failed, so the typed name is kept.
 * @param {(tripId: string) => void} props.onOpenTrip
 * @param {((tripId: string) => void)|null} [props.onRestoreTrip] - `null` in local mode (no archiving there); shown per-trip only when truthy **and** the trip is archived **and** the caller's `accessRole` is `'owner'`.
 * @param {boolean} props.canCreateTrips
 */
export default function HomeView({ trips, onAddTrip, onOpenTrip, onRestoreTrip, canCreateTrips }) {
  const [name, setName] = useState('');
  const [showArchived, setShowArchived] = useState(false);

  const activeTrips = useMemo(() => trips.filter((trip) => !trip.archived_at), [trips]);
  const archivedTrips = useMemo(() => trips.filter((trip) => trip.archived_at), [trips]);

  /** Create-group submit: ignores an empty (whitespace-only) name; otherwise passes the trimmed name to `onAddTrip` and clears the input unless that resolves to `false`. When creation fails (for example a duplicate trip name) `App.jsx` shows the error and the typed name is kept so it can be corrected. */
  async function handleSubmit(e) {
    e.preventDefault();
    if (!name.trim()) return;
    const created = await onAddTrip(name.trim());
    // Keep the typed name if creation failed (App.jsx shows the error).
    if (created === false) return;
    setName('');
  }

  /** Renders one trip tile. `{ archived }` only controls the archive styling and whether a Restore button can appear - it does not re-derive "is this trip archived" from `trip.archived_at` itself, so it must be passed consistently by the caller (it is: `true` only from the archived-trips map below). */
  function renderTripTile(trip, { archived } = {}) {
    const canManage = trip.accessRole === 'owner';
    return (
      <article className="trip-tile" key={trip.id} data-archived={archived || undefined}>
        <span>
          <strong>{trip.name}</strong>
          {archived && <small>Archived</small>}
          <small>{trip.memberCount} members - {trip.expenseCount} expenses</small>
          {trip.accessRole && <small>Your role: {trip.accessRole}</small>}
          {canManage && trip.pendingCount > 0 && (
            <small>{trip.pendingCount} pending join {trip.pendingCount === 1 ? 'request' : 'requests'}</small>
          )}
        </span>
        <span className="trip-total">
          <small>Total spent</small>
          <strong>INR {formatAmount(trip.totalSpent || 0)}</strong>
        </span>
        <div className="row wrap-gap">
          <button className="secondary-button" type="button" onClick={() => onOpenTrip(trip.id)}>
            Open
          </button>
          {archived && canManage && onRestoreTrip ? (
            <button className="secondary-button" type="button" onClick={() => onRestoreTrip(trip.id)}>
              Restore
            </button>
          ) : null}
        </div>
      </article>
    );
  }

  return (
    <div className="stack xl">
      <section className="card stack">
        <div>
          <p className="eyebrow">Groups</p>
          <h2>Create trip group</h2>
        </div>
        <form className="inline-form" onSubmit={handleSubmit}>
          <input
            required pattern=".*\S.*" title="Enter a group name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Goa2026"
            disabled={!canCreateTrips}
          />
          <button type="submit" disabled={!canCreateTrips}>Create</button>
        </form>
        {!canCreateTrips ? <p className="muted">Sign in to create a new group.</p> : null}
      </section>

      <section className="stack">
        <div>
          <p className="eyebrow">Your groups</p>
          <h2>Select a trip</h2>
        </div>
        <div className="trip-grid">
          {activeTrips.length ? activeTrips.map((trip) => renderTripTile(trip)) : (
            <div className="card">
              <p className="muted">No active groups yet. Create your first trip group.</p>
            </div>
          )}
        </div>
      </section>

      {archivedTrips.length ? (
        <section className="stack">
          <button
            type="button"
            className="secondary-button"
            onClick={() => setShowArchived((v) => !v)}
          >
            {showArchived ? 'Hide archived groups' : `Show archived groups (${archivedTrips.length})`}
          </button>
          {showArchived ? (
            <div className="trip-grid">
              {archivedTrips.map((trip) => renderTripTile(trip, { archived: true }))}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
