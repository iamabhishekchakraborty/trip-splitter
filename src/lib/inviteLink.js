// Keep a pending invitation on this history entry across refreshes and account
// changes. Remove it from the address before loading the Google button.
export function pendingInvitation() {
  return new URLSearchParams(location.search).get('invite') || history.state?.tripInvite || '';
}

export function hideInvitation() {
  const url = new URL(location.href);
  const tripInvite = url.searchParams.get('invite');
  if (!tripInvite) return;
  url.searchParams.delete('invite');
  history.replaceState({ ...history.state, tripInvite }, '', url);
}

export function finishInvitation(token) {
  if (pendingInvitation() !== token) return;
  const url = new URL(location.href);
  url.searchParams.delete('invite');
  const state = { ...history.state };
  delete state.tripInvite;
  history.replaceState(state, '', url);
}
