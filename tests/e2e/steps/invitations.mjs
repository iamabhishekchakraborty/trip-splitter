import { Given, When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { api, app, magicLink, rest, rpc } from '../local.mjs';
import { button, roster } from './access.mjs';

Given('Google cannot load on the sign-in page', async function () {
  const tab = this.visitor = await this.newPage();
  await tab.goto(app);
  await expect(tab.getByRole('alert')).toContainText('couldn’t load');
  await expect(button(tab, 'Send login link')).toBeEnabled();
});

When('an email login request hits the rate limit', async function () {
  const tab = this.visitor;
  await tab.route(api + '/auth/v1/otp*', route =>
    route.fulfill({ status: 429, json: { message: 'Synthetic rate limit' } }));
  await tab.getByLabel('Email address').fill('limited@example.test');
  await button(tab, 'Send login link').click();
});

Then('the sign-in page keeps the address and explains when to retry', async function () {
  const tab = this.visitor;
  await expect(tab.getByRole('alert')).toContainText('try again later');
  await expect(tab.getByLabel('Email address')).toHaveValue('limited@example.test');
  await expect(button(tab, 'Send login link')).toBeEnabled();
});

async function signIn(page, address) {
  await page.getByPlaceholder('you@example.com').fill(address);
  await button(page, 'Send login link').click();
  await expect(page.getByText(/Magic link sent/)).toBeVisible();
  let link;
  await expect.poll(async () => Boolean(link = await magicLink(address)), { timeout: 15000 }).toBe(true);
  // Keep the requesting tab open, as in the original manual two-tab flow.
  const callback = await page.context().newPage();
  await callback.goto(link).catch(() => { throw Error('Failed to open local verification link'); });
  await expect(callback.locator('.account-compact')).toContainText(address);
  return callback;
}

Given('an existing owner signs in through Mailpit', async function () {
  const owner = await this.actor('Owner');
  const tab = await this.newPage();
  await tab.goto(app);
  owner.page = await signIn(tab, owner.email);
});

When('the owner creates a trip from the home page', async function () {
  const owner = this.actors.Owner;
  await owner.page.getByPlaceholder('Goa2026').fill(this.name);
  await button(owner.page, 'Create').click();
  await expect(owner.page.locator('.group-header')).toContainText('Your role: owner');
  await expect(owner.page.locator('.total-box strong')).toHaveText('INR 0.00');
  const rows = await rpc(owner, 'trip_home_summaries');
  expect(rows).toHaveLength(1);
  this.trip = rows[0].id;
});

When('the owner creates a member invitation for Priya', async function () {
  const page = this.actors.Owner.page;
  await page.getByLabel('Invite email (optional)').fill(this.address('Priya'));
  await button(page, 'Create invite token').click();
  const link = page.locator('input[readonly]');
  await expect(link).toBeVisible();
  await expect(page.locator('.feedback')).toHaveText('Invitation created. Copy the link from Active invites.');
  this.url = await link.inputValue();
  expect(new URL(this.url).origin).toBe(app);
  expect(Boolean(new URL(this.url).searchParams.get('invite'))).toBe(true);
});

Then("the owner's email cannot accept Priya's invitation", async function () {
  const page = this.actors.Owner.page;
  await page.goto(this.url);
  await expect(page.locator('.error-banner')).toContainText('different email');
});

When('Priya follows the invitation and signs in through Mailpit', async function () {
  const tab = await this.newPage();
  await tab.goto(this.url);
  this.priya = await signIn(tab, this.address('Priya'));
});

Then('Priya joins once as a member and sees no account emails', async function () {
  const page = this.priya;
  await expect(page.locator('.group-header')).toContainText('Your role: member');
  await expect(page.locator('.info-banner')).toHaveText('Invitation accepted.');
  expect(new URL(page.url()).searchParams.has('invite')).toBe(false);
  await expect(roster(page).locator('article')).toHaveCount(2);
  await expect(roster(page)).not.toContainText('@');
  await expect(roster(page)).toContainText(/Member [a-f0-9]{6}/);
  await expect(button(page, 'Create invite token')).toHaveCount(0);
  await page.getByLabel('Display name').fill('Priya');
  await button(page.locator('.account-compact'), 'Save').click();
  await expect(roster(page)).toContainText('Priya');
});

Then('the owner sees a used invitation without its email and token', async function () {
  const page = await this.open('Owner');
  await expect(roster(page)).toContainText('Priya');
  await expect(roster(page)).toContainText('No active invites');
  await page.getByRole('button', { name: /Show invite history/ }).click();
  await expect(roster(page)).toContainText('Used:');
  const history = roster(page).locator('[data-invite-state="history"]');
  await expect(history).toHaveCSS('opacity', '1');
  await expect(history).toContainText(/Used: \d{2} [A-Za-z]+ \d{4}, \d{2}:\d{2}/);
  await expect(roster(page)).not.toContainText('@example.test');
  expect((await roster(page).innerText()).includes(new URL(this.url).searchParams.get('invite'))).toBe(false);
  await expect(roster(page).locator('input[readonly]')).toHaveCount(0);
});

Then('Priya cannot use the link twice', async function () {
  await this.priya.goto(this.url);
  await expect(this.priya.locator('.info-banner')).toContainText('already been used');
  const ledger = await rpc(this.actors.Owner, 'trip_ledger', { p_trip_id: this.trip });
  expect(ledger.memberships).toHaveLength(2);
  expect(ledger.members).toHaveLength(2);
});

Then('signing out clears the group list', async function () {
  const page = this.priya;
  await expect(page.locator('.trip-tile')).toContainText(this.name);
  await button(page, 'Sign out').click();
  await expect(button(page, 'Send login link')).toBeVisible();
  await expect(page.locator('.trip-tile')).toHaveCount(0);
});

Given('the owner creates another private trip', async function () {
  await rpc(this.actors.Owner, 'create_trip_with_owner', { trip_name: 'Private ' + this.id });
  expect(await rpc(this.actors.Owner, 'trip_home_summaries')).toHaveLength(2);
});

Then('Priya sees only the shared trip through REST', async function () {
  const rows = await rpc(this.actors.Priya, 'trip_home_summaries');
  expect(rows.map(row => row.id)).toEqual([this.trip]);
});

Then("a second invite cannot change Priya's existing role", async function () {
  const invite = await this.invite('Owner', 'Priya', 'admin');
  const response = await rest(this.actors.Priya, 'rpc/accept_trip_invitation', { p_token: invite.token });
  expect(response.status).toBe(400);
  expect(response.data.message).toMatch(/already a member/);
  const [trip] = await rpc(this.actors.Priya, 'trip_home_summaries');
  expect(trip.accessRole).toBe('member');
});
