/**
 * Application root - and the app's single "controller".
 *
 * `App` owns every piece of application state, loads all data (from
 * Supabase, or from `lib/localStore.js` in local demo mode), exposes
 * every write as a `handle*` function, and derives the numbers the UI
 * shows (member summary, suggested transfers, total spent). Everything
 * in `components/` is presentational: it receives data and callbacks as
 * props. This is the only file that imports a data source (`lib/supabase.js`
 * or `lib/localStore.js`).
 *
 * Layout of this file, roughly top to bottom:
 * 1. Module-level helpers that turn raw Supabase/PostgREST errors into
 *    actionable messages (`getFriendlyErrorMessage` and friends).
 * 2. State, mode/permission flags, and data loading (`loadHomeData`,
 *    `loadCurrentProfile`, `loadTripData`).
 * 3. Effects that bootstrap the auth session and initial data.
 * 4. `handle*` functions, grouped by feature: auth and profile,
 *    groups/invitations/roles, expenses and settlements, exports.
 * 5. Derived values (member summary, settlements, total spent) and the
 *    rendered tree: `HomeView` when no trip is open, otherwise the
 *    group view.
 *
 * Two modes, decided once by `hasSupabaseConfig` in `lib/supabase.js`:
 * - Local demo mode (`isLocalMode`): data lives in browser storage via
 *   `lib/localStore.js`. There is no sign-in, roles, invitations or
 *   archiving, and every capability flag below is simply true.
 * - Supabase mode: data, auth and permissions come from Supabase.
 *
 * Handlers report failures with `setError(...)` and successes with
 * `setInfo(...)`; both render as banners above the content. Handlers
 * generally catch and report their own errors rather than throwing to
 * the caller.
 *
 * Authorization is enforced by the database (RLS policies and RPC
 * checks). The role flags in this file only decide what the UI offers.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import Header from './components/Header';
import AuthPanel from './components/AuthPanel';
import HomeView from './components/HomeView';
import InviteAcceptPanel from './components/InviteAcceptPanel';
import GroupHeader from './components/GroupHeader';
import MembersPanel from './components/MembersPanel';
import ExpenseForm from './components/ExpenseForm';
import BalancesPanel from './components/BalancesPanel';
import ExpensesList from './components/ExpensesList';
import GroupAccessPanel from './components/GroupAccessPanel';
import { hasSupabaseConfig, supabase } from './lib/supabase';
import { computeMemberSummary, simplifySettlements, validateExpense } from './lib/balances';
import { downloadExpensesCsv, downloadSummaryCsv, exportTripReportPdf } from './lib/exports';
import {
  addLocalExpense,
  addLocalMember,
  addLocalTrip,
  deleteLocalExpense,
  loadLocalHomeData,
  loadLocalTripData,
  updateLocalExpense
} from './lib/localStore';

/**
 * Detects the "column user_profiles.display_name does not exist" error,
 * which means the database schema is older than this code.
 *
 * @param {string|{message?: string}|null|undefined} errorLike - A message string or an error-like object.
 * @returns {boolean}
 */
function isMissingDisplayNameColumnError(errorLike) {
  const message = typeof errorLike === 'string' ? errorLike : errorLike?.message || '';
  return message.includes('column user_profiles.display_name does not exist');
}

/**
 * Detects any PostgREST "schema cache" error (missing table, column or
 * function in the API cache). Callers use it to tolerate optional
 * queries - invitations, memberships - failing while the schema is
 * behind, instead of blocking the whole screen.
 *
 * @param {string|{message?: string}|null|undefined} errorLike
 * @returns {boolean}
 */
function isSchemaCacheError(errorLike) {
  const message = typeof errorLike === 'string' ? errorLike : errorLike?.message || '';
  return message.includes('schema cache');
}

/**
 * Detects a "column does not exist" error for one specific column, in
 * either of the two wordings Postgres produces (`column t.c does not
 * exist` and `column "c" of relation "t" does not exist`).
 *
 * It does not match PostgREST's "Could not find the 'c' column of 't'
 * in the schema cache" wording - that case is covered by
 * {@link isSchemaCacheError}.
 *
 * @param {string|{message?: string}|null|undefined} errorLike
 * @param {string} tableName
 * @param {string} columnName
 * @returns {boolean}
 */
function isMissingColumnError(errorLike, tableName, columnName) {
  const message = typeof errorLike === 'string' ? errorLike : errorLike?.message || '';
  const one = `column ${tableName}.${columnName} does not exist`;
  const two = `column "${columnName}" of relation "${tableName}" does not exist`;
  return message.includes(one) || message.includes(two);
}

/**
 * Pulls the missing object's name out of a schema-cache error message,
 * for display. Looks for a table first (`table 'x'`), then a function
 * (`function name(`).
 *
 * @param {string} message
 * @returns {string} A short hint sentence, or `''` if neither was found.
 */
function getSchemaCacheObjectHint(message) {
  const tableMatch = message.match(/table '([^']+)'/i);
  if (tableMatch?.[1]) return `Missing table in API cache: ${tableMatch[1]}.`;

  const functionMatch = message.match(/function ([^ ]+)\(/i);
  if (functionMatch?.[1]) return `Missing function in API cache: ${functionMatch[1]}.`;

  return '';
}

/**
 * Maps raw database/API errors to messages a user can act on. Used at
 * essentially every `setError(...)` call site in this file.
 *
 * Checks run in order, and the order matters - the specific cases come
 * before the generic schema-cache one:
 * 1. `public.trip_memberships` missing from the schema cache
 * 2. `user_profiles.display_name` column missing
 * 3. any other schema-cache error (adds the missing object's name when
 *    it can find one, plus the `NOTIFY pgrst, 'reload schema'` steps)
 * 4. "stack depth limit exceeded" (an RLS policy recursion)
 * Anything else is returned unchanged.
 *
 * The messages point at `supabase/schema.sql`; keep them in sync if
 * that file is ever renamed or moved.
 *
 * @param {string|{message?: string}|null|undefined} errorLike - A message string or an error-like object. With no usable message the result is `'Unexpected error.'`.
 * @returns {string}
 */
function getFriendlyErrorMessage(errorLike) {
  const message = typeof errorLike === 'string' ? errorLike : errorLike?.message || 'Unexpected error.';

  if (message.includes("Could not find the table 'public.trip_memberships' in the schema cache")) {
    return [
      'Database schema is not updated for this app version.',
      'In Supabase SQL Editor, run the latest `supabase/schema.sql` from this repo, then refresh and try again.'
    ].join(' ');
  }

  if (isMissingDisplayNameColumnError(message)) {
    return [
      'Your database is missing the `display_name` column in `user_profiles`.',
      "Run the latest `supabase/schema.sql`, then run `NOTIFY pgrst, 'reload schema';` and refresh localhost."
    ].join(' ');
  }

  if (message.includes('schema cache')) {
    const hint = getSchemaCacheObjectHint(message);
    return [
      'Supabase schema cache looks stale.',
      hint,
      "In SQL Editor run `NOTIFY pgrst, 'reload schema';`, wait a few seconds, then retry.",
      'If it still fails, re-run latest `supabase/schema.sql` in the same Supabase project configured in your `.env`.'
    ].filter(Boolean).join(' ');
  }

  if (message.toLowerCase().includes('stack depth limit exceeded')) {
    return [
      'Database policy recursion was triggered.',
      'Apply the latest `supabase/schema.sql` from this repo (includes RLS recursion fix), then retry.'
    ].join(' ');
  }

  return message;
}

/**
 * Today's date as `YYYY-MM-DD` in the user's local time zone - the same value
 * `ExpenseForm` uses for its default date. (`new Date().toISOString()` would
 * give the UTC date instead, which is a day behind for a few hours after local
 * midnight in time zones ahead of UTC, such as India.)
 *
 * @returns {string}
 */
function getLocalDateString() {
  const today = new Date();
  const month = String(today.getMonth() + 1).padStart(2, '0');
  const day = String(today.getDate()).padStart(2, '0');
  return `${today.getFullYear()}-${month}-${day}`;
}

/**
 * Root component. Takes no props. Renders the page shell (header and
 * banners) and, once data has loaded, either the home view or the open
 * group.
 *
 * @returns {import('react').ReactElement}
 */
export default function App() {
  /*
   * Data state.
   * - trips: home-screen summaries (member/expense counts, total spent,
   *   and the caller's role for each trip).
   * - selectedTripId: '' means the home view; a trip id means the group
   *   view (see isGroupView).
   * - selectedTrip / members / expenses: the open trip's data. Each
   *   expense has its `splits` attached.
   * - groupMemberships: who can sign in to the open trip, enriched with
   *   the trip-specific participant name.
   * - groupInvites / groupPastInvites: active vs used-or-expired
   *   invitations, loaded by two separate queries.
   * - membershipByTrip: { tripId: role } for the signed-in user across
   *   all their trips.
   */
  const loadSequence = useRef(0);
  const pendingCreate = useRef(null);
  const pendingInvite = useRef(null);
  const [inviteAwaitingEmail, setInviteAwaitingEmail] = useState('');
  const writeInFlight = useRef(false);
  const [saving, setSaving] = useState(false);
  const [trips, setTrips] = useState([]);
  const [selectedTripId, setSelectedTripId] = useState('');
  const [selectedTrip, setSelectedTrip] = useState(null);
  const [members, setMembers] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [groupMemberships, setGroupMemberships] = useState([]);
  const [groupInvites, setGroupInvites] = useState([]);
  const [groupPastInvites, setGroupPastInvites] = useState([]);
  const [membershipByTrip, setMembershipByTrip] = useState({});
  /*
   * Auth, loading and message state.
   * - session: the Supabase auth session, or null when signed out. Always
   *   null in local mode.
   * - currentProfile: the signed-in user's profile ({ user_id, email,
   *   display_name }), or null. A neutral fallback is used
   *   when the real profile cannot be loaded.
   * - loading: true while home or trip data is being fetched (starts
   *   true). While it is true the page shows "Loading trip data..."
   *   instead of the content.
   * - authLoading: true only while the initial session check runs; shows
   *   "Checking authentication...".
   * - pdfExporting: true while a PDF report is being generated; disables
   *   the PDF button.
   * - error / info: banner texts ('' means no banner). Handlers set them;
   *   loadHomeData clears error, and loadTripData clears both.
   */
  const [session, setSession] = useState(null);
  const [currentProfile, setCurrentProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authLoading, setAuthLoading] = useState(false);
  const [pdfExporting, setPdfExporting] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  /*
   * Mode and permission flags, derived on every render.
   * currentRole is the signed-in user's role in the open trip, or ''
   * when no trip is open. In local mode there are no accounts or roles, so every
   * capability flag is true.
   * - isAdmin: owner or admin. isOwner: owner only.
   * - canAddExpenses: any member, whatever their role.
   * - canCreateTrips: any signed-in user.
   * In Supabase mode these flags only decide what the UI offers; the
   * database enforces the real rules (RLS policies and RPC checks), so a
   * flag being true never grants access by itself.
   */
  const isLocalMode = !hasSupabaseConfig;
  const isGroupView = Boolean(selectedTripId);

  const currentRole = membershipByTrip[selectedTripId] || '';
  const isAdmin = isLocalMode || currentRole === 'owner' || currentRole === 'admin';
  const isOwner = isLocalMode || currentRole === 'owner';
  const archived = Boolean(selectedTrip?.archived_at);
  const canAddExpenses = !archived && (isLocalMode || Boolean(currentRole));
  const canCreateTrips = isLocalMode || Boolean(session?.user);

  /**
   * Returns the UI to "no trip open": clears the selected trip and its
   * members, expenses, memberships and both invitation lists. Leaves the
   * home-screen `trips` list, `membershipByTrip`, the loading flag and
   * the banners alone. Called at the start of `loadHomeData` and on
   * sign-out.
   */
  function clearTripState() {
    setSelectedTripId('');
    setSelectedTrip(null);
    setMembers([]);
    setExpenses([]);
    setGroupMemberships([]);
    setGroupInvites([]);
    setGroupPastInvites([]);
  }

  async function loadHomeData() {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    clearTripState();
    try {
      let rows = [];
      if (isLocalMode) {
        rows = loadLocalHomeData().trips.map(trip => ({ ...trip, accessRole: 'owner' }));
      } else if (session?.user) {
        const result = await supabase.rpc('trip_home_summaries').throwOnError();
        rows = result.data;
      }
      if (sequence !== loadSequence.current) return;
      setTrips(rows);
      setMembershipByTrip(Object.fromEntries(rows.map(trip => [trip.id, trip.accessRole])));
    } catch (err) {
      if (sequence === loadSequence.current) {
        setTrips([]);
        setError(getFriendlyErrorMessage(err));
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }

  /**
   * Loads the signed-in user's profile into `currentProfile`. Clears it
   * in local mode or when there is no session.
   *
   * Reads `user_profiles`; if the database predates the `display_name`
   * column it retries without it. The resulting `display_name` is always
   * filled: when it is empty, or no profile row exists, it falls back to
   * a neutral member label. A schema-cache error becomes a
   * soft info message and a neutral fallback profile is used; any
   * other error becomes an error banner and leaves the current profile
   * unchanged.
   *
   * @param {Object|null} [activeSession=session] - The session to load for. The auth effects pass the session they have just received explicitly, because the `session` state has not been updated yet at that moment.
   * @returns {Promise<void>}
   */
  async function loadCurrentProfile(activeSession = session) {
    if (isLocalMode || !activeSession?.user?.id) {
      setCurrentProfile(null);
      return;
    }

    const defaultName = 'Member ' + activeSession.user.id.slice(0, 6);
    let profile = null;
    let profileError = null;

    const profileWithDisplayNameRes = await supabase
      .from('user_profiles')
      .select('user_id, email, display_name')
      .eq('user_id', activeSession.user.id)
      .maybeSingle();

    profile = profileWithDisplayNameRes.data;
    profileError = profileWithDisplayNameRes.error;

    if (profileError && isMissingDisplayNameColumnError(profileError)) {
      const fallbackRes = await supabase
        .from('user_profiles')
        .select('user_id, email')
        .eq('user_id', activeSession.user.id)
        .maybeSingle();

      profile = fallbackRes.data ? { ...fallbackRes.data, display_name: null } : null;
      profileError = fallbackRes.error;
    }

    if (profileError) {
      if (isSchemaCacheError(profileError)) {
        setCurrentProfile({
          user_id: activeSession.user.id,
          email: activeSession.user.email || '',
          display_name: defaultName
        });
        setInfo(
          "Using a temporary display name while profile details load."
        );
        return;
      }

      setError(getFriendlyErrorMessage(profileError));
      return;
    }

    if (!profile) {
      setCurrentProfile({
        user_id: activeSession.user.id,
        email: activeSession.user.email || '',
        display_name: defaultName
      });
      return;
    }

    setCurrentProfile({
      ...profile,
      display_name: profile.display_name || defaultName
    });
  }

  async function loadTripData(tripId) {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setError('');
    setInfo('');
    try {
      let ledger;
      let activeInvites = [];
      let pastInvites = [];
      if (isLocalMode) {
        ledger = loadLocalTripData(tripId);
      } else {
        const fetchLedger = async () => (await supabase.rpc('trip_ledger', { p_trip_id: tripId }).throwOnError()).data;
        ledger = await fetchLedger();
        const role = ledger?.memberships.find(m => m.user_id === session?.user?.id)?.role;
        if (!role) {
          if (sequence === loadSequence.current) {
            setInfo('You no longer have access to this group.');
            await loadHomeData();
          }
          return;
        }
        if (!ledger.trip.archived_at && !ledger.members.some(m => m.user_id === session.user.id)) {
          await supabase.rpc('ensure_trip_member_record', { p_trip_id: tripId }).throwOnError();
          ledger = await fetchLedger();
        }
        if (!ledger.trip.archived_at && (role === 'owner' || role === 'admin')) {
          const [active, past] = await Promise.all([
            supabase.from('trip_invitations').select('id,token,role,invited_email,expires_at')
              .is('accepted_at', null).is('revoked_at', null)
              .eq('trip_id', tripId).order('created_at', { ascending: false }).throwOnError(),
            supabase.rpc('trip_invitation_history', { p_trip_id: tripId }).throwOnError()
          ]);
          activeInvites = active.data;
          pastInvites = past.data;
        }
      }
      if (!ledger?.trip) throw new Error('Trip unavailable.');
      for (const expense of ledger.expenses) validateExpense(expense, ledger.members);
      if (sequence !== loadSequence.current) return;
      const memberships = ledger.memberships || [];
      const role = isLocalMode ? 'owner' : memberships.find(m => m.user_id === session?.user?.id)?.role;
      setMembershipByTrip(current => ({ ...current, [tripId]: role }));
      setSelectedTripId(tripId);
      setSelectedTrip(ledger.trip);
      setMembers(ledger.members);
      setExpenses(ledger.expenses);
      setGroupMemberships(memberships);
      setGroupInvites(activeInvites);
      setGroupPastInvites(pastInvites);
    } catch (err) {
      if (sequence === loadSequence.current) {
        clearTripState();
        setError('Group balances and exports unavailable. ' + getFriendlyErrorMessage(err));
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }

  /*
   * Bootstrap effect, run once the mode is known.
   * - Local mode: load the home screen straight away; there is nothing
   *   to sign in to.
   * - Supabase mode: read the existing session once, then subscribe to
   *   auth changes (sign-in, sign-out, token refresh) and keep `session`
   *   and `currentProfile` in step with them. The subscription is removed
   *   on cleanup, and `active` stops the one-time session read from
   *   updating state after the effect has been torn down.
   */
  useEffect(() => {
    if (isLocalMode) {
      loadHomeData();
      return;
    }

    let active = true;
    setAuthLoading(true);

    supabase.auth.getSession().then(({ data, error: authError }) => {
      if (!active) return;
      if (authError) setError(getFriendlyErrorMessage(authError));
      setSession(data.session || null);
      if (data.session) loadCurrentProfile(data.session);
      setAuthLoading(false);
    });

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, currentSession) => {
      setSession(currentSession || null);
      if (currentSession) {
        loadCurrentProfile(currentSession);
      } else {
        setCurrentProfile(null);
      }
    });

    return () => {
      active = false;
      authListener.subscription.unsubscribe();
    };
  }, [isLocalMode]);

  /*
   * Supabase mode: reload the home screen whenever the signed-in user
   * changes - on the first run with no session (an empty list) and after
   * every sign-in or sign-out. It depends on the user id, not the whole
   * session, so a token refresh for the same user does not reload.
   * `loadHomeData` also closes any open trip.
   */
  useEffect(() => {
    if (isLocalMode) return;
    loadHomeData();
  }, [isLocalMode, session?.user?.id]);

  // Recheck only the caller's membership and archive state. Avoid reloading
  // an unchanged ledger, which would discard unsaved expense form values.
  useEffect(() => {
    const userId = session?.user?.id;
    if (isLocalMode || !selectedTripId || !userId || loading) return;
    const controller = new AbortController();
    const sequence = loadSequence.current;
    let checking = false;
    async function checkAccess() {
      if (document.hidden || checking || controller.signal.aborted) return;
      checking = true;
      const { data, error: checkError } = await supabase.from('trips')
        .select('archived_at,trip_memberships!inner(role)')
        .eq('id', selectedTripId)
        .eq('trip_memberships.user_id', userId)
        .abortSignal(controller.signal)
        .maybeSingle();
      checking = false;
      // A failed connection says nothing about the user's permissions.
      if (checkError || controller.signal.aborted || sequence !== loadSequence.current) return;
      if (!data) {
        setInfo('You no longer have access to this group.');
        await loadHomeData();
      } else if (data.trip_memberships[0]?.role !== currentRole || Boolean(data.archived_at) !== archived) {
        await loadTripData(selectedTripId);
      }
    }
    if (error) checkAccess();
    const timer = window.setInterval(checkAccess, 30000);
    document.addEventListener('visibilitychange', checkAccess);
    window.addEventListener('focus', checkAccess);
    window.addEventListener('online', checkAccess);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', checkAccess);
      window.removeEventListener('focus', checkAccess);
      window.removeEventListener('online', checkAccess);
    };
  }, [isLocalMode, selectedTripId, session?.user?.id, currentRole, archived, loading, error]);

  /*
   * Supabase mode: load the profile whenever the signed-in user changes.
   * The auth callbacks in the bootstrap effect also load it directly, so
   * on a fresh page load the profile can be requested more than once.
   * That is harmless, just redundant.
   */
  useEffect(() => {
    if (isLocalMode || !session?.user?.id) return;
    loadCurrentProfile(session);
  }, [isLocalMode, session?.user?.id]);

  /**
   * Sends the sign-in email (a magic link). Does nothing in local mode.
   * Clears both banners first, then shows an info message on success or
   * an error banner on failure (including Supabase's email rate limit).
   *
   * If the page was opened from an invitation link (`?invite=<token>`),
   * the token is carried into the link's redirect URL so the invitation
   * is accepted automatically after sign-in. The redirect always lands
   * on the site root (`window.location.origin`); the original path and
   * any other query or hash are not preserved. The redirect URL must be
   * allowed under Supabase > Authentication > URL Configuration.
   *
   * Resolves `true` if the email was sent and `false` if not (an error
   * banner is set), so `AuthPanel` can keep the typed address for a retry.
   *
   * @param {string} email
   * @returns {Promise<boolean>}
   */
  async function handleSendOtp(email) {
    if (isLocalMode) return false;
    setError('');
    setInfo('');

    // Preserve ?invite= token through the magic link redirect so auto-join works after sign-in
    const redirectTo = new URL(window.location.origin);
    const inviteToken = new URLSearchParams(window.location.search).get('invite');
    if (inviteToken) redirectTo.searchParams.set('invite', inviteToken);
    // Auth syncs across tabs. The tab opening the email link handles auto-join.
    setInviteAwaitingEmail(inviteToken || '');

    const { error: otpError } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: redirectTo.toString() }
    });

    if (otpError) {
      setInviteAwaitingEmail('');
      setError(getFriendlyErrorMessage(otpError));
      return false;
    }

    setInfo(`Magic link sent to ${email}. Open your inbox to continue.`);
    return true;
  }

  /**
   * Signs out. Does nothing in local mode. On success it shows an info
   * message, closes any open trip and clears the profile; the home list
   * itself is emptied by the effect that reloads it when the signed-in
   * user changes. On failure it shows an error banner and changes
   * nothing else.
   *
   * @returns {Promise<void>}
   */
  async function handleLogout() {
    if (isLocalMode) return;
    setError('');
    setInfo('');
    const { error: logoutError } = await supabase.auth.signOut();
    if (logoutError) {
      setError(getFriendlyErrorMessage(logoutError));
      return;
    }
    setInfo('Signed out successfully.');
    clearTripState();
    setCurrentProfile(null);
  }

  /**
   * Renames the signed-in user's member row in the open trip to
   * `displayName`, then reloads that trip so the UI shows it. Does
   * nothing if no trip is open or nobody is signed in. Despite its name
   * it only updates (the user's rows in other trips keep their old
   * names); the one insert is a legacy path for databases without
   * `members.user_id`.
   *
   * If the user has no member row in this trip, the update matches
   * nothing and nothing happens. Member names are unique within a trip,
   * so renaming to a name another member already uses fails: the
   * database error is shown in the error banner while the profile name,
   * saved just before, stays changed.
   *
   * @param {string} displayName
   * @returns {Promise<void>}
   */
  async function tryUpsertMemberNameForCurrentTrip(displayName) {
    if (!selectedTripId || !session?.user?.id) return;

    const { error: memberUpdateError } = await supabase
      .from('members')
      .update({ name: displayName })
      .eq('trip_id', selectedTripId)
      .eq('user_id', session.user.id);

    if (memberUpdateError) {
      if (isMissingColumnError(memberUpdateError, 'members', 'user_id')) {
        const { error: legacyInsertError } = await supabase
          .from('members')
          .insert({
            trip_id: selectedTripId,
            name: displayName
          });

        if (legacyInsertError && legacyInsertError.code !== '23505') {
          setError(getFriendlyErrorMessage(legacyInsertError));
          return;
        }
      } else {
        setError(getFriendlyErrorMessage(memberUpdateError));
        return;
      }
    }

    await loadTripData(selectedTripId);
  }

  /**
   * Saves a new display name. Does nothing in local mode or when signed
   * out.
   *
   * Saves to the profile through the `update_my_display_name` RPC and
   * refreshes `currentProfile`. If the database refuses with an
   * access-rule error (`42501` on `user_profiles`), the name is still
   * used for this session and an info message says it could not be saved
   * globally; any other error stops here with an error banner. If a trip
   * is open, the user's member row in that trip is renamed too
   * (`tryUpsertMemberNameForCurrentTrip`); their rows in other trips are
   * not.
   *
   * @param {string} displayName
   * @returns {Promise<void>}
   */
  async function handleUpdateDisplayName(displayName) {
    if (isLocalMode || !session?.user) return;

    const { data: profile, error: profileError } = await supabase
      .rpc('update_my_display_name', { p_display_name: displayName })
      .single();

    if (profileError) {
      const profileMessage = getFriendlyErrorMessage(profileError);
      if (
        profileError.code === '42501' &&
        (profileMessage.includes('user_profiles') || profileMessage.toLowerCase().includes('row-level security'))
      ) {
        setInfo(
          'Display name could not be saved to global profile due to current DB policy state. It will still be used in this session/group.'
        );
        setCurrentProfile((current) => ({
          user_id: session.user.id,
          email: current?.email || session.user.email || '',
          display_name: displayName
        }));
      } else {
        setError(profileMessage);
        return;
      }
    }

    if (profile) {
      setCurrentProfile({
        user_id: session.user.id,
        email: profile.email || session.user.email || '',
        display_name: profile.display_name || displayName
      });
    }

    if (selectedTripId && !archived) {
      await tryUpsertMemberNameForCurrentTrip(displayName);
    }
  }

  /**
   * Creates a group and opens it. Clears both banners first.
   *
   * - Local mode: adds the trip to browser storage and opens it; a
   *   duplicate name is caught and shown as an error.
   * - Supabase mode: needs a signed-in user. Calls the
   *   `create_trip_with_owner` RPC, which makes the caller the owner and
   *   gives them a member record. Trip names are unique across all
   *   users, so a name someone else has used fails here with the
   *   database's own message. On success it refreshes the home list and
   *   then opens the new trip.
   *
   * On success it shows "Group created. You are the owner." once the new
   * trip is open (the message is set after the reloads, because opening
   * a trip clears the banners).
   *
   * Resolves `true` if the group was created, `false` if it failed (an
   * error banner is set), so `HomeView` can keep the typed name.
   *
   * @param {string} name
   * @returns {Promise<boolean>}
   */
  async function handleAddTrip(name) {
    setError('');
    setInfo('');

    if (isLocalMode) {
      try {
        const trip = addLocalTrip(name);
        await loadTripData(trip.id);
        return true;
      } catch (localError) {
        setError(localError.message);
        return false;
      }
    }

    if (!session?.user) {
      setError('Sign in before creating a group.');
      return false;
    }

    const { data: trip, error: tripError } = await supabase.rpc('create_trip_with_owner', {
      trip_name: name
    });

    if (tripError) {
      setError(getFriendlyErrorMessage(tripError));
      return false;
    }

    await loadHomeData();
    await loadTripData(trip.id, { ...trip, accessRole: 'owner' });
    // Set after the reloads: loadTripData clears the banners when it starts.
    setInfo('Group created. You are the owner.');
    return true;
  }

  /**
   * Archives or restores a trip through the `set_trip_archived` RPC
   * (owner only - enforced by the database). Does nothing in local
   * mode, which has no archiving. Shows an info message and refreshes
   * the home list, which also closes the trip if it was open. It takes
   * any trip id, so it serves both the group header's Archive button and
   * the home screen's Restore buttons.
   *
   * @param {string} tripId
   * @param {boolean} archived - `true` to archive, `false` to restore.
   * @returns {Promise<void>}
   */
  async function handleSetTripArchived(tripId, archived) {
    if (isLocalMode) return;

    setError('');
    setInfo('');
    const { error: archiveError } = await supabase.rpc('set_trip_archived', {
      p_trip_id: tripId,
      p_archived: archived
    });

    if (archiveError) {
      setError(getFriendlyErrorMessage(archiveError));
      return;
    }

    setInfo(archived ? 'Group archived. It is now hidden from the active list.' : 'Group restored to active list.');
    await loadHomeData();
  }

  /**
   * Handler for the group header's Archive button: asks for confirmation
   * (a browser dialog), then calls `handleSetTripArchived` for the open
   * trip. Does nothing if no trip is open.
   *
   * @returns {Promise<void>}
   */
  async function handleArchiveCurrentTrip() {
    if (!selectedTripId) return;
    const confirmed = window.confirm(
      `Archive "${selectedTrip?.name || 'this group'}"?\n\nEveryone can still view and export this group. Changes will be locked until an owner restores it.`
    );
    if (!confirmed) return;
    await handleSetTripArchived(selectedTripId, true);
  }

  /**
   * Redeems an invitation token through the `accept_trip_invitation`
   * RPC. Does nothing in local mode and needs a sign-in.
   *
   * On success it refreshes the home list and opens the trip the
   * invitation was for. Two outcomes are treated as soft results rather
   * than failures, each shown as an info message and followed by a home
   * list refresh: an "already used" invitation, and "already a member"
   * (the database refuses so an existing member's role can never be
   * changed by accepting a link, and the invitation stays unused). Any
   * other error becomes an error banner. Who may accept - expiry, reuse,
   * revocation and the email restriction - is decided by the database
   * function, not here.
   *
   * On success the "Invitation accepted." message is set after the trip
   * has opened (opening a trip clears the banners).
   *
   * Resolves `true` when the token is finished with (accepted, or one of
   * the soft outcomes above) and `false` on a real error, so
   * `InviteAcceptPanel` keeps the token for another try.
   *
   * @param {string} token
   * @returns {Promise<boolean>}
   */
  async function handleAcceptInvite(token) {
    const pending = pendingInvite.current;
    const userId = session?.user?.id;
    if (pending?.token === token && pending.userId === userId) return pending.result;
    const request = { token, userId, result: acceptInvite(token) };
    pendingInvite.current = request;
    try {
      return await request.result;
    } finally {
      if (pendingInvite.current === request) pendingInvite.current = null;
    }
  }

  async function acceptInvite(token) {
    if (isLocalMode) return false;
    if (!session?.user) {
      setError('Sign in before accepting invites.');
      return false;
    }

    setError('');
    setInfo('');
    const { data: tripId, error: inviteError } = await supabase.rpc('accept_trip_invitation', {
      p_token: token
    });

    // A home refresh remounts the invite form. Consume a finished URL before refreshing.
    if (!inviteError || /already (a member|used|accepted)/.test(inviteError.message || '')) {
      const url = new URL(window.location.href);
      if (url.searchParams.get('invite') === token) {
        url.searchParams.delete('invite');
        window.history.replaceState({}, '', url);
      }
    }

    if (inviteError) {
      const msg = inviteError.message || '';
      // The database refuses when the user is already in the group (and leaves the invitation
      // unused), so accepting a link can never change an existing member's role.
      if (msg.includes('already a member')) {
        setInfo('You are already a member of that group - open it from your list. The invitation was not used.');
        await loadHomeData();
        return true;
      }
      // Already used, either by this user earlier or by someone else.
      if (msg.includes('already used') || msg.includes('already accepted')) {
        setInfo('This invitation has already been used. If you already joined, open the group from your list; otherwise ask the admin for a new invite.');
        await loadHomeData();
        return true;
      }
      setError(getFriendlyErrorMessage(inviteError));
      return false;
    }

    await loadHomeData();
    if (tripId) await loadTripData(tripId);
    // Set after the reloads: loadTripData clears the banners when it starts.
    setInfo('Invitation accepted.');
    return true;
  }

  /**
   * Adds a guest member name (someone without an account) to the open
   * trip. Needs a trip to be open and admin/owner rights. The admin-only
   * rule is enforced here and in the UI; the database itself only
   * requires the caller to be a member for this insert.
   *
   * - Local mode: adds to browser storage; a duplicate name is caught
   *   and shown.
   * - Supabase mode: inserts into `members`. Names are unique within a
   *   trip, so a duplicate fails with the database's message.
   * The trip is reloaded afterwards. Resolves `true` if the member was
   * added and `false` if it failed (an error banner is set), so
   * `MembersPanel` can keep the typed name.
   *
   * @param {string} name
   * @returns {Promise<boolean>}
   */
  async function handleAddMember(name) {
    if (!selectedTripId) {
      setError('Create or select a trip before adding members.');
      return false;
    }

    if (!isAdmin) {
      setError('Only owner/admin can add members.');
      return false;
    }

    if (isLocalMode) {
      try {
        addLocalMember(selectedTripId, name);
        await loadTripData(selectedTripId);
        return true;
      } catch (localError) {
        setError(localError.message);
        return false;
      }
    }

    const { error: memberError } = await supabase.from('members').insert({ trip_id: selectedTripId, name });
    if (memberError) {
      setError(getFriendlyErrorMessage(memberError));
      return false;
    }
    await loadTripData(selectedTripId);
    return true;
  }

  /**
   * Saves one expense through the `save_expense_with_splits` RPC:
   * creates it, or updates it when `expenseId` is given. The RPC writes
   * the expense and its splits together and validates them on the
   * server. The expense always belongs to the open trip
   * (`selectedTripId`); `is_settlement` defaults to `false` when the
   * payload omits it.
   *
   * A failure shows an error banner and resolves `false`; success
   * resolves `true`. It reloads nothing - callers do that.
   *
   * @param {{description: string, amount: number, paid_by: string, split_type: string, expense_date: string, splits: Array<{member_id: string, share_amount: number}>, is_settlement?: boolean}} payload
   * @param {string|null} [expenseId=null] - Id of the expense to update, or `null` to create one.
   * @returns {Promise<boolean>}
   */
  async function saveExpenseWithRpc(payload, expenseId = null) {
    const signature = JSON.stringify([selectedTripId, session.user.id, payload]);
    if (!expenseId && pendingCreate.current?.signature !== signature) {
      pendingCreate.current = { signature, id: crypto.randomUUID() };
    }
    const { error: saveError } = await supabase.rpc('save_expense_with_splits', {
      p_trip_id: selectedTripId,
      p_description: payload.description,
      p_amount: payload.amount,
      p_paid_by: payload.paid_by,
      p_split_type: payload.split_type,
      p_expense_date: payload.expense_date,
      p_splits: payload.splits,
      p_expense_id: expenseId,
      p_request_id: expenseId ? null : pendingCreate.current.id,
      p_expected_version: payload.expected_version ?? null,
      p_is_settlement: payload.is_settlement || false
    });

    if (saveError) {
      setError(getFriendlyErrorMessage(saveError));
      return false;
    }

    if (!expenseId) pendingCreate.current = null;
    return true;
  }

  async function runWrite(action) {
    if (writeInFlight.current) return false;
    writeInFlight.current = true;
    setSaving(true);
    try {
      if (isLocalMode && navigator.locks) return await navigator.locks.request('trip-splitter:data', action);
      return await action();
    } catch (err) {
      setError(getFriendlyErrorMessage(err));
      return false;
    } finally {
      writeInFlight.current = false;
      setSaving(false);
    }
  }

  /**
   * Adds an expense to the open trip. It checks, in order, that a trip
   * is open, that the splits add up to the amount exactly, and
   * that the user may add expenses; the first failure shows an error
   * banner and stops. Otherwise it saves (to browser storage in local
   * mode, through `saveExpenseWithRpc` otherwise) and reloads the trip.
   * After a failed save nothing is reloaded.
   *
   * Resolves `true` once the expense is saved and `false` if a check or
   * the save failed (an error banner is set), so `ExpenseForm` keeps what
   * was typed.
   *
   * @param {Object} payload - Same shape as the payload of {@link saveExpenseWithRpc}.
   * @returns {Promise<boolean>}
   */
  async function handleAddExpense(payload) {
    if (!selectedTripId) {
      setError('Create or select a trip before adding expenses.');
      return false;
    }

    try {
      validateExpense(payload, members);
    } catch (err) {
      setError(err.message);
      return false;
    }

    if (!canAddExpenses) {
      setError('Join this group before adding expenses.');
      return false;
    }

    if (isLocalMode) {
      addLocalExpense(selectedTripId, payload);
      await loadTripData(selectedTripId);
      return true;
    }

    const didSave = await saveExpenseWithRpc(payload);
    if (!didSave) return false;
    await loadTripData(selectedTripId);
    return true;
  }

  /**
   * Records a suggested transfer as paid. It checks that a trip is open,
   * that the user may add expenses and that the transfer names both
   * members, then asks for confirmation (a browser dialog) and saves a
   * settlement expense: description "Settlement: A paid B", paid by the
   * person who owed, a manual split giving the full amount to the
   * recipient, and `is_settlement: true`. The trip is reloaded
   * afterwards.
   *
   * The expense is dated with the user's local date
   * (`getLocalDateString`). The "Settlement recorded." message is set
   * after the trip reload, because the reload clears the banners.
   *
   * @param {{from: string, to: string, fromId: string, toId: string, amount: number}} settlement - One item of the suggested-transfers list (`simplifySettlements`).
   * @returns {Promise<void>}
   */
  async function handleMarkSettled(settlement) {
    if (!selectedTripId) {
      setError('Create or select a trip first.');
      return;
    }

    if (!canAddExpenses) {
      setError('Join this group before recording a settlement.');
      return;
    }

    if (!settlement.fromId || !settlement.toId) {
      setError('Could not identify the members for this settlement.');
      return;
    }

    const confirmed = window.confirm(
      `Record that ${settlement.from} paid ${settlement.to} INR ${settlement.amount.toFixed(2)}?\n\nThis will be added as a settlement entry and the balances will update accordingly.`
    );
    if (!confirmed) return;

    const payload = {
      description: `Settlement: ${settlement.from} paid ${settlement.to}`,
      amount: settlement.amount,
      paid_by: settlement.fromId,
      split_type: 'manual',
      expense_date: getLocalDateString(),
      is_settlement: true,
      expected_version: selectedTrip.ledger_version || 0,
      splits: [{ member_id: settlement.toId, share_amount: settlement.amount }]
    };

    if (isLocalMode) {
      addLocalExpense(selectedTripId, payload);
      await loadTripData(selectedTripId);
      setInfo('Settlement recorded.');
      return;
    }

    const didSave = await saveExpenseWithRpc(payload);
    if (!didSave) return;
    await loadTripData(selectedTripId);
    // Set after the reload: loadTripData clears the banners when it starts.
    setInfo('Settlement recorded.');
  }

  /**
   * Saves changes to an existing expense. It applies the same
   * split-total check as `handleAddExpense`, saves to browser storage in
   * local mode or through `saveExpenseWithRpc` otherwise, and reloads
   * the trip. Unlike `handleAddExpense` it reports the outcome: `true`
   * when saved, `false` when a check or the save failed (an error banner
   * is set), so `ExpensesList` can keep the edit form open on failure.
   * Who may edit (the creator, or an admin/owner) is enforced by the
   * database.
   *
   * @param {string} expenseId
   * @param {Object} payload - Same shape as the payload of {@link saveExpenseWithRpc}.
   * @returns {Promise<boolean>}
   */
  async function handleEditExpense(expenseId, payload) {
    if (!selectedTripId) return false;

    try {
      validateExpense(payload, members);
    } catch (err) {
      setError(err.message);
      return false;
    }

    if (isLocalMode) {
      updateLocalExpense(selectedTripId, expenseId, payload);
      await loadTripData(selectedTripId);
      return true;
    }

    const didSave = await saveExpenseWithRpc(payload, expenseId);
    if (!didSave) return false;
    await loadTripData(selectedTripId);
    return true;
  }

  /**
   * Deletes an expense after a browser confirmation dialog ("cannot be
   * undone"). Local mode deletes from browser storage; otherwise it
   * calls the `delete_expense_with_permission` RPC, which allows only
   * the creator or an admin/owner. The trip is reloaded on success; a
   * failure shows an error banner.
   *
   * @param {string} expenseId
   * @returns {Promise<void>}
   */
  async function handleDeleteExpense(expenseId) {
    if (!selectedTripId) return;
    if (!window.confirm('Delete this expense? This action cannot be undone.')) return;

    if (isLocalMode) {
      deleteLocalExpense(selectedTripId, expenseId);
      await loadTripData(selectedTripId);
      return;
    }

    const { error: deleteError } = await supabase.rpc('delete_expense_with_permission', {
      p_expense_id: expenseId
    });
    if (deleteError) {
      setError(getFriendlyErrorMessage(deleteError));
      return;
    }
    await loadTripData(selectedTripId);
  }

  /**
   * Downloads the Expense CSV through `downloadExpensesCsv`: one row per
   * expense, settlements included and marked. With no expenses it shows
   * an info message instead; otherwise it shows one when the download
   * starts.
   */
  function handleDownloadDetailedCsv() {
    if (!expenses.length) {
      setInfo('Add at least one expense before downloading the detailed CSV.');
      return;
    }

    downloadExpensesCsv({
      tripName: selectedTrip?.name || 'Trip group',
      expenses,
      members
    });
    setInfo('Detailed expense CSV downloaded.');
  }

  /**
   * Downloads the Settlement CSV through `downloadSummaryCsv`: the trip
   * total, each member's paid/share/net, and the transfers still to be
   * paid. `totalSpent` excludes settlement entries, and `settlements` is
   * the list of *suggested* transfers, not the recorded settlement
   * expenses. Needs at least one member; otherwise it shows an info
   * message.
   */
  function handleDownloadSummaryCsv() {
    if (!memberSummary.length) {
      setInfo('Add at least one member before downloading the summary CSV.');
      return;
    }

    downloadSummaryCsv({
      tripName: selectedTrip?.name || 'Trip group',
      totalSpent,
      memberSummary,
      settlements
    });
    setInfo('Settlement summary CSV downloaded.');
  }

  /**
   * Generates and downloads the PDF report through `exportTripReportPdf`.
   * Needs at least one member or expense. While it runs `pdfExporting` is
   * true (which disables the button) and an info message says so; on
   * success the message changes to "PDF downloaded successfully."; on
   * failure a generic error banner is shown - the underlying error is
   * neither logged nor displayed. `pdfExporting` is reset in every case.
   *
   * @returns {Promise<void>}
   */
  async function handleExportPdf() {
    if (!memberSummary.length && !expenses.length) {
      setInfo('Add members or expenses before exporting the PDF.');
      return;
    }

    setPdfExporting(true);
    setInfo('Generating PDF, please wait...');
    try {
      await exportTripReportPdf({
        tripName: selectedTrip?.name || 'Trip group',
        totalSpent,
        memberSummary,
        settlements,
        expenses,
        members
      });
      setInfo('PDF downloaded successfully.');
    } catch (err) {
      setError('Failed to generate PDF. Please try again.');
    } finally {
      setPdfExporting(false);
    }
  }

  /**
   * Creates an invitation for the open trip through the
   * `create_trip_invitation` RPC, then reloads the trip so the new
   * invite appears in the active list. Does nothing in local mode and
   * needs admin/owner rights (checked here for a friendly message; the
   * RPC enforces it too). The invitation expires after 7 days, the RPC's
   * default.
   *
   * After the reload it shows an info message carrying the new link (set
   * afterwards because the reload clears the banners); the link is also
   * in the Active invites list. Resolves `true` if the invitation was
   * created and `false` if not (an error banner is set), so the invite
   * form can keep what was typed.
   *
   * @param {{invited_email: string|null, role: string}} details - `invited_email` restricts who can accept it (`null` allows any signed-in user); `role` is `'member'` or `'admin'`.
   * @returns {Promise<boolean>}
   */
  async function handleCreateInvite({ invited_email, role }) {
    if (!selectedTripId || isLocalMode) return false;
    if (!isAdmin) {
      setError('Only owner/admin can create invites.');
      return false;
    }

    setError('');
    const { data: newInvite, error: inviteError } = await supabase.rpc('create_trip_invitation', {
      p_trip_id: selectedTripId,
      p_invited_email: invited_email,
      p_role: role
    });

    if (inviteError) {
      setError(getFriendlyErrorMessage(inviteError));
      return false;
    }

    await loadTripData(selectedTripId);

    // Set after the reload: loadTripData clears the banners when it starts.
    if (newInvite?.token) {
      const inviteUrl = `${window.location.origin}${window.location.pathname}?invite=${newInvite.token}`;
      setInfo(`Invite link created: ${inviteUrl}`);
    }
    return true;
  }

  /**
   * Removes a user's access to the open trip through the
   * `remove_trip_member` RPC; the database refuses to remove the last
   * owner. Does nothing in local mode and needs admin/owner rights. It
   * asks for no confirmation itself - `GroupAccessPanel` does. The
   * user's `members` row (the name in past expenses) is kept. Afterwards
   * it refreshes the home list and then reopens the same trip.
   *
   * @param {string} userId - The auth user id, not the `members` id.
   * @returns {Promise<void>}
   */
  async function handleRemoveTripMember(userId) {
    if (!selectedTripId || isLocalMode) return;
    if (!isAdmin) {
      setError('Only owner/admin can remove users.');
      return;
    }
    const activeTripId = selectedTripId;

    const { error: removeError } = await supabase.rpc('remove_trip_member', {
      p_trip_id: activeTripId,
      p_user_id: userId
    });

    if (removeError) {
      setError(getFriendlyErrorMessage(removeError));
      return;
    }

    await loadHomeData();
    await loadTripData(activeTripId);
    setInfo('Member access removed.');
  }

  /**
   * Changes a user's role in the open trip through the
   * `update_trip_member_role` RPC. Does nothing in local mode. Owner
   * only: checked here for a friendly message and enforced by the
   * database, which also refuses to demote the last owner. It changes
   * only the target user's role - nobody else's - and reloads the trip.
   * Confirmations are `GroupAccessPanel`'s job.
   *
   * @param {string} userId - The auth user id.
   * @param {string} role - `'member'`, `'admin'` or `'owner'`.
   * @returns {Promise<void>}
   */
  async function handleUpdateRole(userId, role) {
    if (!selectedTripId || isLocalMode) return;
    if (!isOwner) {
      setError('Only owner can change roles.');
      return;
    }

    const { error: roleError } = await supabase.rpc('update_trip_member_role', {
      p_trip_id: selectedTripId,
      p_user_id: userId,
      p_role: role
    });

    if (roleError) {
      setError(getFriendlyErrorMessage(roleError));
      return;
    }

    await loadTripData(selectedTripId);
  }

  /*
   * Derived values, recomputed only when their inputs change.
   * - memberSummary: each member's paid / share / net (lib/balances.js).
   *   Settlement expenses are included, because they are real payments.
   * - balances: an unchanged copy of memberSummary; the extra step has
   *   no effect.
   * - settlements: the *suggested* transfers that would settle the
   *   group, computed from balances. These are not the recorded
   *   settlement expenses.
   * - totalSpent: the sum of real expenses; settlement entries are
   *   excluded.
   * - memberMap: a { memberId: name } lookup for ExpensesList.
   * - headerAccountSlot: the compact account panel for the header; only
   *   present when signed in (Supabase mode).
   */
  const memberSummary = useMemo(() => computeMemberSummary(members, expenses), [members, expenses]);
  const balances = useMemo(
    () => memberSummary.map((member) => ({ ...member, balance: member.balance })),
    [memberSummary]
  );
  const settlements = useMemo(() => simplifySettlements(balances), [balances]);
  // Settlement rows are transfers between members, not spending - exclude them from the total.
  const totalSpent = useMemo(
    () => expenses.filter((item) => !item.is_settlement).reduce((sum, item) => sum + Number(item.amount || 0), 0),
    [expenses]
  );
  const memberMap = useMemo(() => Object.fromEntries(members.map((member) => [member.id, member.name])), [members]);
  const headerAccountSlot = !isLocalMode && session?.user ? (
    <AuthPanel
      session={session}
      profile={currentProfile}
      onSendOtp={handleSendOtp}
      onLogout={handleLogout}
      onUpdateDisplayName={handleUpdateDisplayName}
      compact
    />
  ) : null;

  /*
   * Page layout. From the top: the header; the sign-in card (Supabase
   * mode, signed out); the notices - demo-mode note, "Checking
   * authentication...", then the info and error banners; and finally the
   * content.
   * While `loading` is true the content is a loading card. Otherwise:
   * - Group view (a trip is open): group header; members and the add-expense form; the access panel (Supabase mode,
   *   user is a member); balances; expense history.
   * - Home view: the invitation box (Supabase mode) and the trip list.
   */
  return (
    <div className="app-shell">
      <main className="container stack xl">
        <Header isLocalMode={isLocalMode} accountSlot={headerAccountSlot} />
        {!isLocalMode && !session?.user ? (
          <AuthPanel
            session={session}
            profile={currentProfile}
            onSendOtp={handleSendOtp}
            onLogout={handleLogout}
            onUpdateDisplayName={handleUpdateDisplayName}
          />
        ) : null}
        {isLocalMode ? (
          <div className="info-banner">
            Running in local demo mode. Add Supabase values to <code>.env</code> when you are ready to persist shared trip data.
          </div>
        ) : null}
        {authLoading ? <div className="card"><p>Checking authentication...</p></div> : null}
        {info ? <div className="info-banner">{info}</div> : null}
        {error ? <div className="error-banner">{error}</div> : null}
        {loading ? <div className="card"><p>Loading trip data...</p></div> : (
          isGroupView ? (
            <>
              <GroupHeader
                tripName={selectedTrip?.name || 'Trip group'}
                totalSpent={totalSpent}
                role={currentRole}
                onBack={() => { setInfo(''); loadHomeData(); }}
                onDownloadDetailedCsv={handleDownloadDetailedCsv}
                onDownloadSummaryCsv={handleDownloadSummaryCsv}
                onExportPdf={handleExportPdf}
                canDownloadDetailedCsv={expenses.length > 0}
                canDownloadSummaryCsv={memberSummary.length > 0}
                canExportPdf={(memberSummary.length > 0 || expenses.length > 0) && !pdfExporting}
                pdfExporting={pdfExporting}
                onArchive={handleArchiveCurrentTrip}
                canArchive={!isLocalMode && isOwner && !archived}
              />
              {archived && (
                <div className="info-banner" role="status">
                  This group is archived and read-only. You can still view and export reports.
                  {isOwner && (
                    <button className="secondary-button" type="button" onClick={() => handleSetTripArchived(selectedTripId, false)}>
                      Restore group
                    </button>
                  )}
                </div>
              )}
              <section className={archived ? 'stack' : 'grid-panel main-grid'}>
                <MembersPanel members={members} onAddMember={name => runWrite(() => handleAddMember(name))} canManageMembers={isAdmin && !archived} />
                {!archived && <ExpenseForm members={members} onAddExpense={payload => runWrite(() => handleAddExpense(payload))} saving={saving} canAddExpenses={canAddExpenses} />}
              </section>
              {!isLocalMode && currentRole ? (
                <GroupAccessPanel
                  session={session}
                  isOwner={isOwner}
                  isAdmin={isAdmin}
                  readOnly={archived}
                  tripName={selectedTrip?.name || 'Trip group'}
                  memberships={groupMemberships}
                  invites={groupInvites}
                  pastInvites={groupPastInvites}
                  onCreateInvite={handleCreateInvite}
                  onRemoveMember={handleRemoveTripMember}
                  onUpdateRole={handleUpdateRole}
                />
              ) : null}
              <BalancesPanel
                memberSummary={memberSummary}
                settlements={settlements}
                onMarkSettled={archived ? undefined : item => runWrite(() => handleMarkSettled(item))}
                canMarkSettled={canAddExpenses && !saving}
              />
              <ExpensesList
                expenses={expenses}
                members={members}
                memberMap={memberMap}
                canManageExpense={expense => canAddExpenses && (isAdmin || expense.created_by === session?.user?.id)}
                saving={saving}
                onEditExpense={(id, payload) => runWrite(() => handleEditExpense(id, payload))}
                onDeleteExpense={id => runWrite(() => handleDeleteExpense(id))}
              />
            </>
          ) : (
            <>
              {!isLocalMode ? (
                <InviteAcceptPanel disabled={!session?.user} inviteAwaitingEmail={inviteAwaitingEmail} onAcceptInvite={handleAcceptInvite} />
              ) : null}
              <HomeView
                trips={trips}
                onAddTrip={name => runWrite(() => handleAddTrip(name))}
                onOpenTrip={loadTripData}
                onRestoreTrip={isLocalMode ? null : (tripId) => handleSetTripArchived(tripId, false)}
                canCreateTrips={canCreateTrips}
              />
            </>
          )
        )}
      </main>
    </div>
  );
}
