import { Given, When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { rest, rpc } from '../local.mjs';

export const button = (scope, name) => scope.getByRole('button', { name, exact: true });
export const roster = page => page.locator('section').filter({ has: page.getByRole('heading', { name: 'Roles and invitations' }) });
const row = (page, name) => roster(page).locator('article').filter({
  has: page.locator('strong').and(page.getByText(name, { exact: true }))
});
const focus = page => page.evaluate(() => window.dispatchEvent(new Event('focus')));

Given('a private trip with an owner', async function () {
  const owner = await this.actor('Owner');
  this.trip = (await rpc(owner, 'create_trip_with_owner', { trip_name: this.name })).id;
  expect(this.trip).toBeTruthy();
});

Given(/^([A-Za-z]+) joins as a (member|co-owner)$/, async function (name, role) {
  await this.join(name, 'member');
  if (role === 'co-owner') {
    await rpc(this.actors.Owner, 'update_trip_member_role', {
      p_trip_id: this.trip, p_user_id: this.actors[name].id, p_role: 'owner'
    });
  }
});

When('the owner promotes Rahul in Group Access', async function () {
  const owner = await this.open('Owner');
  const rahul = await this.open('Rahul');
  await expect(button(rahul, 'Archive trip')).toHaveCount(0);
  owner.once('dialog', dialog => dialog.accept());
  await row(owner, 'Rahul').getByRole('combobox').selectOption('owner');
  await expect(row(owner, 'Rahul')).toContainText('Role: owner');
  await expect(owner.getByRole('status')).toHaveText('Role updated.');
  await focus(rahul);
});

Then('Rahul can manage the group but cannot remove the creator', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.group-header')).toContainText('Your role: owner');
  await expect(button(page, 'Create invite link')).toBeEnabled();
  await expect(page.getByLabel('Role on join')).toHaveCount(0);
  await expect(row(page, 'Owner')).toBeVisible();
  await expect(button(row(page, 'Owner'), 'Remove')).toHaveCount(0);
  await expect(button(page, 'Archive trip')).toBeVisible();
});

When('the owner archives the trip', async function () {
  const page = this.actors.Owner.page;
  page.once('dialog', dialog => dialog.accept());
  await button(page, 'Archive trip').click();
  await expect(page.getByText(/Group archived/)).toBeVisible();
  await expect(page.locator('.trip-tile')).toHaveCount(0);
  await focus(this.actors.Rahul.page);
});

Then('Rahul sees a read-only ledger with reports', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.getByRole('status')).toContainText('read-only');
  await expect(page.locator('.expense-item')).toContainText('Hotel');
  await expect(page.locator('.total-box strong')).toHaveText('INR 1,000.00');
  for (const label of ['Save expense', 'Add', 'Remove', 'Create invite link', 'Archive trip', 'Leave group', 'Edit', 'Delete', 'Mark as settled']) {
    await expect(button(page, label)).toHaveCount(0);
  }
  await expect(button(page, 'PDF report')).toBeEnabled();
  await page.getByRole('button', { name: /All groups/ }).click();
  await page.getByRole('button', { name: /Show archived/ }).click();
  await expect(page.locator('.trip-tile')).toContainText(this.name);
  await expect(button(page, 'Restore')).toBeVisible();
  await button(page, 'Open').click();
  await expect(page.getByRole('status')).toContainText('read-only');
});

When('the owner restores the trip', async function () {
  const page = this.actors.Owner.page;
  await page.getByRole('button', { name: /Show archived/ }).click();
  await button(page, 'Restore').click();
  await expect(page.getByText(/Group restored/)).toBeVisible();
  await focus(this.actors.Rahul.page);
});

Then('Rahul can record expenses again', async function () {
  await expect(button(this.actors.Rahul.page, 'Save expense')).toBeEnabled();
  await expect(this.actors.Rahul.page.locator('.total-box strong')).toHaveText('INR 1,000.00');
});

When('Rahul removes Priya while she has the trip open', async function () {
  await this.open('Priya');
  const page = await this.open('Rahul');
  page.once('dialog', dialog => dialog.accept());
  await button(row(page, 'Priya'), 'Remove').click();
  await expect(page.getByText('Member access removed.')).toBeVisible();
  await expect(row(page, 'Priya')).toHaveCount(0);
  await page.getByRole('button', { name: /All groups/ }).click();
  await expect(page.locator('.trip-tile')).toBeVisible();
  await expect(page.locator('.feedback')).toHaveCount(0);
});

Then('Priya sees the access notice and loses the trip', async function () {
  const page = this.actors.Priya.page;
  await focus(page);
  await expect(page.getByText('You no longer have access to this group.')).toBeVisible();
  await expect(page.getByPlaceholder('Goa2026')).toBeEnabled();
  await expect(page.locator('.trip-tile, .group-header')).toHaveCount(0);
});

async function denied(actor, name, args, message) {
  const { status, data } = await rest(actor, 'rpc/' + name, args);
  expect(status).toBe(400);
  expect(data.message).toBe(message);
}

async function spend(world, actor, denial) {
  const trip = { p_trip_id: world.trip };
  const ledger = await rpc(world.actors.Owner, 'trip_ledger', trip);
  const payer = ledger.members.find(m => m.user_id === world.actors.Owner.id).id;
  const args = { ...trip, p_description: 'Lunch', p_amount: 100, p_paid_by: payer,
    p_expense_date: '2026-12-27', p_split_type: 'equal', p_splits: [{ member_id: payer, share_amount: 100 }] };
  if (denial) return denied(actor, 'save_expense_with_splits', args, denial);
  return rpc(actor, 'save_expense_with_splits', args);
}

Then('Priya cannot read the ledger or record a payment', async function () {
  expect(await rpc(this.actors.Priya, 'trip_ledger', { p_trip_id: this.trip })).toBeNull();
  await spend(this, this.actors.Priya, 'You are not part of this trip');
});

Then('the REST ledger shows names without account emails', async function () {
  for (const actor of Object.values(this.actors)) {
    const ledger = await rpc(actor, 'trip_ledger', { p_trip_id: this.trip });
    expect(ledger.memberships.map(m => m.display_name).sort()).toEqual(['Owner', 'Priya', 'Rahul']);
    expect(ledger.memberships.every(m => !('email' in m))).toBe(true);
    const result = await rest(actor, 'user_profiles?select=user_id');
    expect(result.status).toBe(200);
    expect(result.data).toEqual([{ user_id: actor.id }]);
  }
});

Then('an outsider cannot see the trip or its expenses', async function () {
  await spend(this, this.actors.Owner);
  const actor = await this.actor('Outsider');
  expect(await rpc(actor, 'trip_home_summaries')).toEqual([]);
  expect(await rpc(actor, 'trip_ledger', { p_trip_id: this.trip })).toBeNull();
  const result = await rest(actor, 'expenses?select=id&trip_id=eq.' + this.trip);
  expect(result.status).toBe(200);
  expect(result.data).toEqual([]);
});

Then('Rahul cannot remove the owner or invite an admin through REST', async function () {
  const args = { p_trip_id: this.trip };
  await denied(this.actors.Rahul, 'remove_trip_member', { ...args, p_user_id: this.actors.Owner.id }, 'The original creator must leave voluntarily');
  await denied(this.actors.Rahul, 'create_trip_invitation', { ...args, p_role: 'admin' }, 'Invitations are for members only');
});

Then('Priya can invite with approval but cannot promote herself', async function () {
  const args = { p_trip_id: this.trip };
  expect((await rpc(this.actors.Priya, 'create_trip_invitation', args)).requires_approval).toBe(true);
  await denied(this.actors.Priya, 'remove_trip_member', { ...args, p_user_id: this.actors.Owner.id }, 'Only owners can remove users');
  await denied(this.actors.Priya, 'update_trip_member_role', { ...args, p_user_id: this.actors.Priya.id, p_role: 'owner' }, 'Only owners can change roles');
});

Then('the archived trip rejects new spending even from the owner', async function () {
  await rpc(this.actors.Owner, 'set_trip_archived', { p_trip_id: this.trip, p_archived: true });
  await spend(this, this.actors.Owner, 'Archived groups are read-only');
});

function trackDepartures(page) {
  const requests = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/rpc/leave_trip')) {
      requests.push(request);
    }
  });
  return requests;
}

Then(/^the sole owner gets guidance to (invite|promote) someone when trying to leave$/, async function (action) {
  const page = await this.open('Owner');
  await page.setViewportSize({ width: 360, height: 640 });
  const requests = trackDepartures(page);
  const leave = button(row(page, 'Owner'), 'Leave group');
  const message = action === 'invite' ? 'Invite someone to the group first' : 'choose Owner from the menu';
  await expect(page.locator('#leave-details')).toBeHidden();
  await expect(page.getByText('Make another member an owner before leaving.')).toBeHidden();
  await leave.click();
  const dialog = page.getByRole('dialog', { name: 'You’re the only owner' });
  await expect(dialog).toContainText(message);
  await expect(button(dialog, 'Leave group')).toHaveCount(0);
  await expect(button(dialog, 'Got it')).toBeFocused();
  await expect(button(dialog, 'Close')).toBeVisible();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (action === 'invite') await page.keyboard.press('Escape');
  else await button(dialog, 'Got it').click();
  await expect(leave).toBeFocused();
  await leave.click();
  await button(dialog, 'Close').click();
  await expect(leave).toBeFocused();
  await expect(row(page, 'Owner')).toContainText('sole owner');
  expect(requests).toHaveLength(0);
});

async function cancelThenLeave(page, tripName, creator) {
  const requests = trackDepartures(page);
  const leave = button(page, 'Leave group');
  await leave.click();
  const dialog = page.getByRole('dialog', { name: `Leave “${tripName}”?` });
  await expect(button(dialog, 'Stay in group')).toBeFocused();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog).toContainText('expenses and balances will stay');
  await expect(dialog).toContainText('new invitation to return as a member');
  if (creator) await expect(dialog).toContainText('permanently give up creator protection');
  else await expect(dialog).not.toContainText('creator protection');
  await button(dialog, 'Stay in group').click();
  await expect(leave).toBeFocused();
  expect(requests).toHaveLength(0);
  await leave.click();
  await button(dialog, 'Leave group').click();
  await expect(page.getByRole('status')).toContainText('You left the group');
  await expect(page.locator('.trip-tile, .group-header')).toHaveCount(0);
  expect(requests).toHaveLength(1);
}

Then('Rahul can cancel and confirm leaving without a creator warning', async function () {
  await cancelThenLeave(await this.open('Rahul'), this.name, false);
  const args = { p_trip_id: this.trip };
  expect(await rpc(this.actors.Rahul, 'trip_ledger', args)).toBeNull();
  const ledger = await rpc(this.actors.Owner, 'trip_ledger', args);
  expect(ledger.memberships.map(m => m.user_id)).toEqual([this.actors.Owner.id]);
});

When('the creator cancels then confirms leaving', async function () {
  const page = await this.open('Owner');
  this.before = await rpc(this.actors.Owner, 'trip_ledger', { p_trip_id: this.trip });
  await expect(row(page, 'Owner')).toContainText('Creator');
  await cancelThenLeave(page, this.name, true);
});

Then('the creator loses access and the ledger is retained', async function () {
  const args = { p_trip_id: this.trip };
  expect(await rpc(this.actors.Owner, 'trip_ledger', args)).toBeNull();
  const ledger = await rpc(this.actors.Rahul, 'trip_ledger', args);
  expect(ledger.expenses).toEqual(this.before.expenses);
  expect(ledger.members.find(m => m.user_id === this.actors.Owner.id).active).toBe(false);
  await denied(this.actors.Rahul, 'leave_trip', args, 'Promote another owner before leaving this group');
});

When('Rahul invites the creator back', async function () {
  const invite = await this.invite('Rahul', 'Owner', 'member');
  const page = this.actors.Owner.page;
  await page.getByPlaceholder('Paste invite link or token').fill(invite.token);
  await button(page, 'Join').click();
  await expect(page.locator('.group-header')).toContainText('Your role: member');
});

Then('the creator returns as a member with the same participant and history', async function () {
  const { Owner, Rahul } = this.actors;
  const args = { p_trip_id: this.trip };
  const ledger = await rpc(Owner, 'trip_ledger', args);
  expect(ledger.expenses).toEqual(this.before.expenses);
  expect(ledger.members).toEqual(this.before.members);
  await expect(row(Owner.page, 'Owner')).not.toContainText('Creator');
  await expect(button(Owner.page, 'Archive trip')).toHaveCount(0);
  for (const role of ['owner', 'member']) {
    await rpc(Rahul, 'update_trip_member_role', { ...args, p_user_id: Owner.id, p_role: role });
  }
  await rpc(Rahul, 'remove_trip_member', { ...args, p_user_id: Owner.id });
  expect(await rpc(Owner, 'trip_ledger', args)).toBeNull();
});

When('Priya opens a link created by Rahul', async function () {
  const issuer = await this.open('Rahul');
  await button(issuer, 'Create invite link').click();
  const link = await issuer.locator('input[readonly]').inputValue();
  this.token = new URL(link).searchParams.get('invite');
  const page = await this.home('Priya');
  await page.goto(link);
  await expect(page.getByText('Waiting for owner approval')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Waiting for owner approval')).toBeVisible();
  await expect(page.locator('.trip-tile, .group-header')).toHaveCount(0);
});

Then('Priya has only a pending request and Rahul cannot approve it', async function () {
  const { Owner, Rahul, Priya } = this.actors;
  const args = { p_trip_id: this.trip };
  expect(await rpc(Priya, 'trip_ledger', args)).toBeNull();
  expect(await rpc(Priya, 'pending_trip_requests', args)).toEqual([]);
  expect(await rpc(Priya, 'accept_trip_invitation', { p_token: this.token })).toBeNull();
  const pending = await rpc(Owner, 'pending_trip_requests', args);
  expect(pending).toHaveLength(1);
  expect(Object.keys(pending[0]).sort()).toEqual(['expires_at', 'id', 'inviter', 'requested_at', 'requester']);
  this.decision = { ...args, p_invitation_id: pending[0].id, p_action: 'approve' };
  await denied(Rahul, 'decide_trip_invitation', this.decision, 'You cannot manage this invitation');
  await denied(Priya, 'decide_trip_invitation', this.decision, 'You are not part of this trip');
  await denied(await this.actor('Other'), 'accept_trip_invitation', { p_token: this.token }, 'Invitation already used');
});

When('the owner approves the request', async function () {
  const page = await this.home('Owner');
  await expect(page.locator('.trip-tile')).toContainText('1 pending join request');
  await button(page, 'Open').click();
  const card = page.locator('[data-invite-state="pending"]');
  await expect(card).toContainText('Priya');
  await expect(card).toContainText('Invited by Rahul');
  await button(card, 'Approve').click();
  await expect(page.getByRole('status')).toHaveText('Request approved.');
  await expect(card).toHaveCount(0);
});

Then('Priya can open the group once and the request is closed', async function () {
  const { Owner, Priya } = this.actors;
  await button(Priya.page, 'Refresh groups').click();
  await expect(Priya.page.locator('.trip-tile')).toHaveCount(1);
  await button(Priya.page, 'Open').click();
  await expect(Priya.page.locator('.group-header')).toContainText('Your role: member');
  await denied(Owner, 'decide_trip_invitation', this.decision, 'Invitation no longer active');
  await denied(Priya, 'accept_trip_invitation', { p_token: this.token }, 'Invitation already used');
});

Then('rejected or withdrawn member requests cannot be accepted later', async function () {
  const { Owner, Rahul } = this.actors;
  const friend = await this.actor('Priya');
  const args = { p_trip_id: this.trip };
  for (const action of ['decline', 'revoke', 'leave']) {
    const invite = await this.invite('Rahul', 'Priya', 'member');
    const decision = { ...args, p_invitation_id: invite.id };
    expect(await rpc(friend, 'accept_trip_invitation', { p_token: invite.token })).toBeNull();
    if (action === 'leave') await rpc(Rahul, 'leave_trip', args);
    else await rpc(action === 'decline' ? Owner : Rahul, 'decide_trip_invitation', { ...decision, p_action: action });
    await denied(Owner, 'decide_trip_invitation', { ...decision, p_action: 'approve' }, 'Invitation no longer active');
    expect(await rpc(friend, 'trip_ledger', args)).toBeNull();
    expect(await rpc(Owner, 'pending_trip_requests', args)).toEqual([]);
  }
});

When('Rahul refreshes his requests without losing a draft and revokes the request', async function () {
  const owner = await this.open('Owner');
  await expect(button(owner, 'Approve')).toBeVisible();
  const page = this.actors.Rahul.page;
  const draft = page.getByLabel('Description', { exact: true });
  await draft.fill('Bus fare');
  await button(page, 'Refresh requests').click();
  const pending = page.locator('[data-invite-state="pending"]');
  await expect(pending).toContainText('Priya');
  await expect(draft).toHaveValue('Bus fare');
  await expect(button(pending, 'Approve')).toHaveCount(0);
  await expect(page.locator('[data-invite-state="active"]')).toHaveCount(0);
  page.once('dialog', dialog => dialog.dismiss());
  await button(pending, 'Revoke').click();
  await expect(pending).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await button(pending, 'Revoke').click();
  await expect(page.getByRole('status')).toHaveText('Invitation revoked.');
  await expect(draft).toHaveValue('Bus fare');
});

Then("the owner's stale approval fails and Priya sees the withdrawal", async function () {
  const { Owner, Priya } = this.actors;
  await button(Owner.page, 'Approve').click();
  await expect(Owner.page.getByRole('alert')).toContainText('Invitation no longer active');
  await expect(button(Owner.page, 'Approve')).toHaveCount(0);
  await button(Priya.page, 'Refresh groups').click();
  await expect(Priya.page.getByText('Revoked', { exact: true })).toBeVisible();
  expect(await rpc(Priya, 'trip_ledger', { p_trip_id: this.trip })).toBeNull();
});
