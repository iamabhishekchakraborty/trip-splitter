import { BeforeAll, AfterAll, Before, After, Status, setDefaultTimeout } from '@cucumber/cucumber';
import { chromium, firefox, webkit, expect } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { api, app, cleanup, googleScript, provision, rpc, startLocal } from './local.mjs';

let browser, server;
setDefaultTimeout(45000);
BeforeAll(async function () {
  server = await startLocal();
});

Before(function () {
  this.id = randomBytes(8).toString('hex');
  this.name = 'Goa ' + this.id;
  this.actors = {};
  this.contexts = [];
  this.emails = new Set();
  this.errors = [];
  this.address = name => {
    const address = 'e2e-' + this.id + '-' + name.toLowerCase() + '@example.test';
    this.emails.add(address);
    return address;
  };
  this.actor = async name => {
    this.actors[name] ??= await provision(this.address(name), name);
    return this.actors[name];
  };
  this.newPage = async actor => {
    const engine = process.env.E2E_BROWSER || 'chromium';
    browser ??= await ({ chromium, firefox, webkit })[engine].launch({ headless: process.env.HEADED !== '1' });
    const context = await browser.newContext({
      serviceWorkers: 'block', acceptDownloads: true,
      storageState: actor && { cookies: [], origins: [{ origin: app, localStorage: [
        { name: 'sb-127-auth-token', value: JSON.stringify(actor.session) }
      ] }] }
    });
    this.contexts.push(context);
    context.setDefaultTimeout(10000);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      // Email scenarios also exercise the fallback when Google is blocked.
      if (url.href === googleScript) return route.abort();
      if (url.origin === 'https://api.fontshare.com' && route.request().resourceType() === 'stylesheet') {
        return route.fulfill({ contentType: 'text/css', body: '' });
      }
      if ([app, api].includes(url.origin) || ['blob:', 'data:'].includes(url.protocol)) return route.continue();
      this.errors.push('Blocked unexpected request to ' + url.origin);
      return route.abort();
    });
    context.on('weberror', event => this.errors.push(event.error().message));
    if (process.env.E2E_TRACE === '1') await context.tracing.start({ snapshots: true, screenshots: true });
    return context.newPage();
  };
  this.home = async name => {
    const actor = await this.actor(name);
    const page = actor.page ??= await this.newPage(actor);
    await page.goto(app);
    await expect(page.locator('.account-compact')).toContainText(actor.email);
    await expect(page.getByPlaceholder('Goa2026')).toBeEnabled();
    return page;
  };
  this.open = async name => {
    const page = await this.home(name);
    const tile = page.locator('.trip-tile').filter({ hasText: this.name });
    await tile.getByRole('button', { name: 'Open' }).click();
    await expect(page.locator('.group-header')).toContainText(this.name);
    return page;
  };
  this.invite = async (issuer, name, role) => rpc(this.actors[issuer], 'create_trip_invitation', {
    p_trip_id: this.trip, p_invited_email: this.address(name), p_role: role
  });
  this.join = async (name, role) => {
    const actor = await this.actor(name);
    const invite = await this.invite('Owner', name, role);
    await rpc(actor, 'accept_trip_invitation', { p_token: invite.token });
  };
});

After(async function ({ result }) {
  const failed = result.status === Status.FAILED || this.errors.length > 0;
  try {
    for (const [i, context] of this.contexts.entries()) {
      if (failed) {
        for (const page of context.pages()) {
          const shot = await page.screenshot({
            mask: [page.locator('.info-banner, input[readonly], input[placeholder*="invite"]')], timeout: 3000
          }).catch(() => null);
          if (shot) await this.attach(shot, 'image/png');
        }
      }
      if (process.env.E2E_TRACE === '1') {
        await context.tracing.stop(failed ? { path: 'test-results/' + this.id + '-' + i + '.zip' } : {});
      }
    }
  } finally {
    await Promise.allSettled(this.contexts.map(context => context.close()));
    await cleanup(this.id, [...this.emails]);
  }
  if (this.errors.length) throw Error(this.errors.join('\n'));
});

AfterAll(async function () {
  try { await browser?.close(); } finally { await server?.close(); }
});
