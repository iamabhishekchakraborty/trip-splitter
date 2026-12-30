import { Given, When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { api, app, googleClient, googleScript } from '../local.mjs';
import { button } from './access.mjs';

// Stand in for the external SDK only in Playwright. Simulate a double callback.
const sdk = `
  window.google = { accounts: { id: {
    initialize(config) { this.config = config; },
    renderButton(container, options) {
      const config = this.config;
      const button = document.createElement('button');
      button.textContent = options.text === 'continue_with' ? 'Continue with Google' : 'Unexpected label';
      button.onclick = () => {
        if (window.cancelPopup) return;
        const response = { credential: 'fixture-' + config.nonce };
        config.callback(response);
        config.callback(response);
      };
      container.append(button);
    }
  } } };
`;

async function visit(world, url) {
  const page = world.visitor = await world.newPage();
  world.requests = world.exchanges = world.claims = 0;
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
  });
  if (url !== app) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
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
