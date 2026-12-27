import { Given, When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { rest, rpc } from '../local.mjs';

export const button = (scope, name) => scope.getByRole('button', { name, exact: true });
export const roster = page => page.locator('section').filter({ has: page.getByRole('heading', { name: 'Roles and invitations' }) });
const row = (page, name) => roster(page).locator('article').filter({ hasText: name });
const focus = page => page.evaluate(() => window.dispatchEvent(new Event('focus')));

Given('a private trip with an owner', async function () {
  const owner = await this.actor('Owner');
  this.trip = (await rpc(owner, 'create_trip_with_owner', { trip_name: this.name })).id;
  expect(this.trip).toBeTruthy();
});

Given(/^([A-Za-z]+) joins as an? (member|admin)$/, async function (name, role) {
  await this.join(name, role);
});

When('the owner promotes Rahul in Group Access', async function () {
  const owner = await this.open('Owner');
  const rahul = await this.open('Rahul');
  await expect(button(rahul, 'Create invite token')).toHaveCount(0);
  owner.once('dialog', dialog => dialog.accept());
  await row(owner, 'Rahul').getByRole('combobox').selectOption('admin');
  await expect(row(owner, 'Rahul')).toContainText('Role: admin');
  await expect(owner.getByRole('status')).toHaveText('Role updated.');
  await focus(rahul);
});

Then('Rahul can invite members but cannot remove the owner or archive', async function () {
  const page = this.actors.Rahul.page;
  await expect(page.locator('.group-header')).toContainText('Your role: admin');
  await expect(button(page, 'Create invite token')).toBeEnabled();
  await expect(page.getByLabel('Role on join').locator('option')).toHaveText(['Member']);
  await expect(row(page, 'Owner')).toBeVisible();
  await expect(button(row(page, 'Owner'), 'Remove')).toHaveCount(0);
  await expect(button(page, 'Archive trip')).toHaveCount(0);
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
  for (const label of ['Save expense', 'Add', 'Remove', 'Restore group', 'Create invite token', 'Archive trip', 'Edit', 'Delete', 'Mark as settled']) {
    await expect(button(page, label)).toHaveCount(0);
  }
  await expect(button(page, 'PDF report')).toBeEnabled();
  await page.getByRole('button', { name: /All groups/ }).click();
  await page.getByRole('button', { name: /Show archived/ }).click();
  await expect(page.locator('.trip-tile')).toContainText(this.name);
  await expect(button(page, 'Restore')).toHaveCount(0);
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
  await denied(this.actors.Rahul, 'remove_trip_member', { ...args, p_user_id: this.actors.Owner.id }, 'Admins can only remove ordinary members');
  await denied(this.actors.Rahul, 'create_trip_invitation', { ...args, p_role: 'admin' }, 'Only owners can invite admins');
});

Then('Priya cannot issue invitations or promote herself', async function () {
  const args = { p_trip_id: this.trip };
  await denied(this.actors.Priya, 'create_trip_invitation', args, 'Only owner/admin can create invites');
  await denied(this.actors.Priya, 'update_trip_member_role', { ...args, p_user_id: this.actors.Priya.id, p_role: 'admin' }, 'Only owner can change roles');
});

Then('the archived trip rejects new spending even from the owner', async function () {
  await rpc(this.actors.Owner, 'set_trip_archived', { p_trip_id: this.trip, p_archived: true });
  await spend(this, this.actors.Owner, 'Archived groups are read-only');
});
