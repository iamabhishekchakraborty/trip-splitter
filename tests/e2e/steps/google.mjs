import { Given, When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { api, app, googleClient, googleScript, rpc } from '../local.mjs';
import { button, roster } from './access.mjs';

// Stand in for the external SDK only in Playwright. Simulate a double callback.
const sdk = `
  window.google = { accounts: { id: {
    initialize(config) { this.config = config; },
    renderButton(container, options) {
      const config = this.config;
      const button = document.createElement('button');
      button.textContent = options.text === 'continue_with' ? 'Continue with Google' : 'Unexpected label';
      button.onclick = () => {
        options.click_listener?.();
        if (window.cancelPopup) return;
        const response = { credential: 'fixture-' + config.nonce };
        config.callback(response);
        config.callback(response);
      };
      container.append(button);
    }
  } } };
`;

async function visit(world, url, blockPopup = false) {
  const page = world.visitor = await world.newPage();
  world.requests = world.exchanges = world.claims = world.nameWrites = 0;
  if (blockPopup) await page.addInitScript(() => {
    if (!sessionStorage.popupRestored) window.open = undefined;
  });
  const used = new Set();
  await page.route(googleScript, route => {
    world.requests++;
    if (route.request().headers().referer !== app + '/') world.errors.push('Unexpected Google referrer');
    return route.fulfill({ contentType: 'text/javascript', body: sdk });
  });
  // Supply genuine local fixture sessions in place of the live provider exchange.
  await page.route(api + '/auth/v1/token?grant_type=id_token', route => {
    world.exchanges++;
    const { provider, nonce, id_token } = route.request().postDataJSON();
    if (provider !== 'google' || !nonce || used.has(nonce)
      || id_token !== 'fixture-' + createHash('sha256').update(nonce).digest('hex')) {
      world.errors.push('Invalid Google exchange or reused nonce');
      return route.abort();
    }
    used.add(nonce);
    return world.identity
      ? route.fulfill({ json: world.identity.session })
      : route.fulfill({ status: 400, json: { message: 'Synthetic rejection' } });
  });
  page.on('request', request => {
    if (request.url().startsWith(api + '/rest/v1/rpc/accept_trip_invitation')) world.claims++;
    if (request.url().startsWith(api + '/rest/v1/rpc/update_my_display_name')) world.nameWrites++;
  });
  if (url !== app) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  if (blockPopup) return;
  await expect(button(page, 'Continue with Google')).toBeVisible();
  expect(await page.evaluate(() => {
    const config = window.google.accounts.id.config;
    return [config.client_id, config.ux_mode, config.auto_select, location.search];
  })).toEqual([googleClient, 'popup', false, '']);
  await expect(page.locator('.trip-tile, .account-compact, input[placeholder*="invite"]')).toHaveCount(0);
  await expect(button(page, 'Send login link')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

Given('a signed-out visitor with the simulated Google button', async function () {
  await visit(this, app);
});

Given("a browser extension prevents pop-ups on Priya's invitation", async function () {
  const invite = await this.invite('Owner', 'Priya', 'member');
  await visit(this, app + '/?invite=' + invite.token, true);
});

When('an extension removes pop-up support just before the click', async function () {
  await this.visitor.evaluate(() => { window.open = undefined; });
  await button(this.visitor, 'Continue with Google').click();
});

async function expectPopupRecovery(page) {
  await expect(page.getByRole('alert')).toContainText(/pop-up.*extension.*refresh/);
  await expect(button(page, 'Continue with Google')).toBeHidden();
  await expect(button(page, 'Send login link')).toBeEnabled();
}

Then('Google sign-in offers recovery without submitting a credential', async function () {
  await expectPopupRecovery(this.visitor);
  expect([this.requests, this.exchanges]).toEqual([1, 0]);
});

Then('the visitor sees recovery instructions and can still request an email link', async function () {
  const page = this.visitor;
  await expectPopupRecovery(page);
  await expect(page.getByText(/Sign in to join this trip/)).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
  expect([this.requests, this.exchanges, this.claims]).toEqual([0, 0, 0]);
});

Then('the visitor can find the support email without signing in', async function () {
  const page = this.visitor;
  const policyOpened = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Privacy Policy' }).click();
  const policy = await policyOpened;
  const email = 'abhishek.devstudio@gmail.com';
  const contact = policy.getByRole('link', { name: email, exact: true });
  await expect(contact).toBeVisible();
  await expect(contact).toHaveAttribute('href', 'mailto:' + email);
  await policy.close();
});

When('pop-ups are restored and the visitor refreshes', async function () {
  await this.visitor.evaluate(() => { sessionStorage.popupRestored = 'yes'; });
  await this.visitor.reload();
  await expect(button(this.visitor, 'Continue with Google')).toBeVisible();
  await expect(this.visitor.getByText(/Sign in to join this trip/)).toBeVisible();
});

Given(/^Priya has a generated label and (a Google name|an email address for a Google name)$/, async function (kind) {
  const actor = await this.actor('Priya');
  this.neutralName = 'Member ' + actor.id.slice(0, 6);
  await rpc(actor, 'update_my_display_name', { p_display_name: this.neutralName });
  const full_name = kind === 'a Google name' ? '  Priya   D’Souza  ' : actor.email;
  actor.session.user.identities.push({ provider: 'google', identity_data: { full_name } });
});

Given('the display name service is unavailable', async function () {
  await this.visitor.route(api + '/rest/v1/rpc/update_my_display_name*', route =>
    route.fulfill({ status: 403, json: { message: 'Synthetic rejection' } }));
});

Then("restoring Priya's session leaves the generated label unchanged", async function () {
  const page = await this.open('Priya');
  await expect(page.getByLabel('Display name')).toHaveValue(this.neutralName);
  await expect(roster(page)).toContainText(this.neutralName);
  await visit(this, app);
});

When('Priya opens the existing trip', async function () {
  await button(this.visitor, 'Open').click();
  await expect(this.visitor.locator('.group-header')).toContainText(this.name);
  expect(this.claims).toBe(0);
});

Then("the account and both trip rosters show Priya's Google name", async function () {
  const name = 'Priya D’Souza';
  await expect(this.visitor.getByLabel('Display name')).toHaveValue(name);
  await expect(roster(this.visitor)).toContainText(name);
  await expect(roster(await this.open('Owner'))).toContainText(name);
  expect(this.nameWrites).toBe(1);
});

When('Priya saves a different display name and signs in again with Google', async function () {
  const page = this.visitor;
  await page.getByLabel('Display name').fill('Pia');
  await button(page.locator('.account-compact'), 'Save').click();
  await expect(roster(page)).toContainText('Pia');
  await button(page, 'Sign out').click();
  await signIn(this, 'Priya');
});

Then('the chosen name is retained without another automatic save', async function () {
  await expect(this.visitor.getByLabel('Display name')).toHaveValue('Pia');
  await button(this.visitor, 'Open').click();
  await expect(roster(this.visitor)).toContainText('Pia');
  expect(this.nameWrites).toBe(2);
});

Then('Priya keeps the neutral name in the account and roster', async function () {
  await expect(this.visitor.getByLabel('Display name')).toHaveValue(this.neutralName);
  await expect(roster(this.visitor)).toContainText(this.neutralName);
  await expect(roster(this.visitor)).not.toContainText('@');
});

Given("a signed-out visitor opens Priya's invitation with the simulated Google button", async function () {
  const invite = await this.invite('Owner', 'Priya', 'member');
  await visit(this, app + '/?invite=' + invite.token);
  await expect(this.visitor.getByText(/Sign in to join this trip/)).toBeVisible();
});

async function signIn(world, name) {
  const page = world.visitor;
  const actor = world.identity = await world.actor(name);
  actor.page = page;
  const before = world.exchanges;
  await button(page, 'Continue with Google').click();
  await expect(page.locator('.account-compact')).toContainText(actor.email);
  expect(world.exchanges).toBe(before + 1);
}

When('the visitor signs in with Google as {word}', async function (name) {
  await signIn(this, name);
});

Then('the new account has no trips', async function () {
  await expect(this.visitor.getByPlaceholder('Goa2026')).toBeEnabled();
  await expect(this.visitor.locator('.trip-tile')).toHaveCount(0);
});

Then('refreshing keeps the owner signed in without another Google request', async function () {
  await this.visitor.reload();
  await expect(this.visitor.locator('.trip-tile')).toContainText(this.name);
  expect(this.requests).toBe(1);
});

When('the visitor cancels Google and retries after a rejected credential', async function () {
  const page = this.visitor;
  await page.evaluate(() => { window.cancelPopup = true; });
  await button(page, 'Continue with Google').click();
  await expect(page.getByText(/No pop-up/)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(this.exchanges).toBe(0);
  await page.evaluate(() => { window.cancelPopup = false; });
  await button(page, 'Continue with Google').click();
  await expect(page.getByRole('alert')).toContainText('try again');
  expect(this.exchanges).toBe(1);
  expect(this.claims).toBe(0);
  await expect(button(page, 'Continue with Google')).toBeVisible();
});

Then('the wrong account cannot join and can sign out to retry', async function () {
  const page = this.visitor;
  await expect(page.getByRole('alert')).toContainText('different email');
  await expect(page.locator('.trip-tile')).toHaveCount(0);
  await button(page, 'Sign out').click();
  await expect(page.getByText(/Sign in to join this trip/)).toBeVisible();
  expect(this.claims).toBe(1);
  this.claims = 0;
  await page.reload();
  await expect(page.getByText(/Sign in to join this trip/)).toBeVisible();
});

When('the visitor requests an email link for Priya without opening it', async function () {
  const page = this.visitor;
  await page.getByText('Existing email sign-in').click();
  await page.getByPlaceholder('you@example.com').fill((await this.actor('Priya')).email);
  await button(page, 'Send login link').click();
  await expect(page.getByRole('status')).toContainText('Magic link sent');
});

Then('Google sign-in opens the invited trip exactly once', async function () {
  const page = this.visitor;
  await expect(page.locator('.group-header')).toContainText(this.name);
  await expect(page.locator('.group-header')).toContainText('Your role: member');
  await expect(page.getByRole('status')).toHaveText('Invitation accepted.');
  expect(this.claims).toBe(1);
  expect(await page.evaluate(() => Boolean(history.state?.tripInvite))).toBe(false);
});

Then('Priya can sign out and return with Google to just that trip and expense', async function () {
  const page = this.visitor;
  await button(page, 'Sign out').click();
  await expect(button(page, 'Continue with Google')).toBeVisible();
  await expect(page.locator('.expense-item, .trip-tile, .group-header')).toHaveCount(0);
  await signIn(this, 'Priya');
  await expect(page.locator('.trip-tile')).toHaveCount(1);
  await expect(page.locator('.trip-tile')).toContainText(this.name);
  await button(page, 'Open').click();
  await expect(page.locator('.expense-item')).toContainText('Taxi');
  expect(this.claims).toBe(1);
});
